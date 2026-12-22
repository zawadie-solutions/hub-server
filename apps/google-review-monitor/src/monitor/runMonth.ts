import type { AsanaClient } from "../asana/client";
import type { AsanaSettings, WalkProgress } from "../asana/sync";
import { SyncCancelled, syncAsana } from "../asana/sync";
import type { ReviewRepo } from "../db/repo";
import { notifyPending } from "../notify/service";
import type { CheckResult, Notifier, ReviewChecker, ReviewRow } from "../types";
import { confirmRemoval, prepareChecker, safeCheck } from "./cycle";

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Runs `fn` over `items`, at most `n` at a time, in order. Stops taking new items once `stop`
 * returns true or one of them throws; the ones already started finish, then the first error is
 * thrown.
 */
export async function inParallel<T>(items: T[], n: number, fn: (item: T) => Promise<void>, stop: () => boolean = () => false): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && next < items.length && !stop()) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (e) {
        failure ??= { error: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

export interface RunMonthResult {
  tasksScanned: number;
  reviewsFound: number;
  checked: number;
  removed: number;
  unknown: number;
  /** False when Google credentials weren't configured — the sync ran but nothing was checked. */
  checkedGoogle: boolean;
  notified: boolean;
  /** True when the run was stopped early via `isCancelled`; the counts cover what was done. */
  cancelled: boolean;
  /** False when the Asana sync was skipped because the month had been synced recently. */
  synced: boolean;
}

/** Limits a run to part of the month: the first or the last `count` reviews, in run order. */
export interface RunSelection {
  from: "first" | "last";
  count: number;
}

/**
 * Picks the reviews a run will check from the month's reviews (already in run order: by
 * location, then id). Whole locations are kept together — one listing is fetched per
 * location whatever the number of its reviews — so the result is `count` reviews rounded
 * up to the end of the location it lands in. No selection means all of them.
 */
export function selectForRun<T extends { location: string | null }>(rows: T[], select?: RunSelection): T[] {
  if (!select || select.count >= rows.length) return rows;
  const ordered = select.from === "first" ? rows : [...rows].reverse();
  let n = Math.max(1, select.count);
  while (n < ordered.length && ordered[n].location === ordered[n - 1].location) n++;
  const picked = ordered.slice(0, n);
  return select.from === "first" ? picked : picked.reverse();
}

/** Run order: one location at a time, alphabetically (no-location reviews last), then by id. */
export function runOrder<T extends { location: string | null; id: number }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) => Number(a.location === null) - Number(b.location === null) || (a.location ?? "").localeCompare(b.location ?? "") || a.id - b.id,
  );
}

/** True when the review has not been checked since `since` (a run that stopped had not reached it yet). */
export const notCheckedSince = (since: Date) => (r: { last_checked_at: Date | string | null }) =>
  !r.last_checked_at || new Date(r.last_checked_at).getTime() < new Date(since).getTime();

/** True when the last check of the review could not tell whether it is still on Google. */
export const checkFailed = (r: { status: string; last_checked_at: Date | string | null }) => r.status === "UNKNOWN" && !!r.last_checked_at;

/** Where a run is, for the dashboard's live progress display. */
export interface RunProgress {
  phase: "syncing" | "checking";
  /** Set when the Asana sync was skipped: how old the sync being used is. Null when this run synced. */
  syncedMinutesAgo: number | null;
  /** Location being checked now (null = reviews with no location, or still syncing). */
  location: string | null;
  /** Locations fully checked so far in this run, in order. */
  doneLocations: (string | null)[];
  totalLocations: number;
  reviewsDone: number;
  reviewsTotal: number;
  /** While syncing: how far the read of Asana has got. Null before it starts and once checking. */
  sync: WalkProgress | null;
  /** Set once every review has had its first check: how many possible removals are being checked a second time. */
  confirming?: number;
}

/**
 * Syncs one Asana project (one month) and checks each of its reviews against Google (if a
 * checker is given) — shared by the `check-month` CLI and the dashboard's "Run now" button,
 * so both behave identically. Pass `notifier: null` to skip notifying on removals (e.g. a
 * quiet historical look-back); pass a real notifier to behave like the live daily job.
 *
 * `retireAfterRun: true` takes every review this run touched out of the daily automated
 * cycle afterward — for a historical month that isn't meant to be checked again tomorrow.
 * Pass `false` for the current month (e.g. running today's check early): those reviews
 * should stay monitored, not get silently dropped from the next 07:00 run.
 */
export async function runMonthCheck(opts: {
  projectGid: string;
  client: AsanaClient;
  asanaSettings: AsanaSettings;
  repo: ReviewRepo;
  checker: ReviewChecker | null;
  notifier: Notifier | null;
  checkDelayMs: number;
  removalRecheckDelayMs: number;
  retireAfterRun: boolean;
  onProgress?: (msg: string) => void;
  /** Called at the start, then whenever the run moves to a new review. */
  onState?: (p: RunProgress) => void;
  /** Keep checking reviews after their removal was notified (KEEP_CHECKING_REMOVED). Default: stop. */
  keepCheckingRemoved?: boolean;
  /** Polled between reviews; returning true stops the run (without retiring); removals found so far are still notified (also when the run crashes). */
  isCancelled?: () => boolean;
  /** Check only part of the month (the whole month is still synced from Asana). Default: all of it. */
  select?: RunSelection;
  /** Skip the Asana sync when this month was last synced less than this long ago. Default: always sync. */
  skipSyncIfSyncedWithinMs?: number;
  /** Use the month's stored reviews without syncing (continuing a stopped run, retrying failed checks). Syncs if none are stored. */
  useStored?: boolean;
  /** After `select`, check only the reviews this returns true for (e.g. those a stopped run had not reached). */
  only?: (r: ReviewRow) => boolean;
}): Promise<RunMonthResult> {
  const log = opts.onProgress ?? (() => {});
  const state: RunProgress = { phase: "syncing", location: null, doneLocations: [], totalLocations: 0, reviewsDone: 0, reviewsTotal: 0, syncedMinutesAgo: null, sync: null };
  const emit = () => opts.onState?.({ ...state, doneLocations: [...state.doneLocations] });
  emit();

  // A month synced recently enough is not read from Asana again: its stored reviews are used as they are.
  let stored: ReviewRow[] | null = null;
  if (opts.useStored) {
    const rows = await opts.repo.reviewsByProject(opts.projectGid);
    if (rows.length) {
      stored = rows;
      const last = (await opts.repo.listAsanaProjects()).find((p) => p.project_gid === opts.projectGid)?.last_synced_at;
      state.syncedMinutesAgo = last ? Math.max(0, Math.floor((Date.now() - new Date(last).getTime()) / 60_000)) : 0;
    }
  } else if (opts.skipSyncIfSyncedWithinMs && opts.skipSyncIfSyncedWithinMs > 0) {
    const last = (await opts.repo.listAsanaProjects()).find((p) => p.project_gid === opts.projectGid)?.last_synced_at;
    const age = last ? Date.now() - new Date(last).getTime() : Number.POSITIVE_INFINITY;
    if (age >= 0 && age < opts.skipSyncIfSyncedWithinMs) {
      const rows = await opts.repo.reviewsByProject(opts.projectGid);
      if (rows.length) {
        stored = rows;
        state.syncedMinutesAgo = Math.floor(age / 60_000);
        log(`Using the Asana sync from ${state.syncedMinutesAgo} minute(s) ago (${rows.length} reviews).`);
      }
    }
  }

  let sync = { tasksScanned: 0, reviewsFound: stored?.length ?? 0 };
  if (!stored) {
    log("Syncing...");
    // Asana answers in bursts, so the dashboard is told at most twice a second.
    let lastEmit = 0;
    let fresh;
    try {
      fresh = await syncAsana(opts.client, opts.repo, { ...opts.asanaSettings, projectGid: opts.projectGid }, {
      isCancelled: opts.isCancelled,
      onProgress: (p) => {
        state.sync = p;
        const now = Date.now();
        if (now - lastEmit >= 500 || p.done === p.total) {
          lastEmit = now;
          emit();
        }
      },
    });
    } catch (e) {
      // Stopped part-way through reading Asana: nothing was written, and the month stays not synced.
      if (!(e instanceof SyncCancelled)) throw e;
      log("Sync cancelled; nothing was saved.");
      return { tasksScanned: 0, reviewsFound: 0, checked: 0, removed: 0, unknown: 0, checkedGoogle: false, notified: false, cancelled: true, synced: false };
    }
    log(`Synced ${fresh.reviewsFound} review tasks (${fresh.created} new).`);
    sync = fresh;
    await opts.repo.markSynced(opts.projectGid);
    stored = await opts.repo.listByAsanaTaskIds(fresh.taskIds);
  }
  const didSync = state.syncedMinutesAgo === null;

  // One location at a time, alphabetically (no-location reviews last), so progress reads top to bottom.
  const synced = runOrder(stored);
  const touchedIds = synced.map((r) => r.id);
  const selected = selectForRun(synced, opts.select);
  const rows = opts.only ? selected.filter(opts.only) : selected;
  if (rows.length < synced.length) log(`Checking ${rows.length} of the ${synced.length} reviews.`);

  if (!opts.checker) {
    if (opts.retireAfterRun) await opts.repo.setMonitoringActive(touchedIds, false);
    return { tasksScanned: sync.tasksScanned, reviewsFound: sync.reviewsFound, checked: 0, removed: 0, unknown: 0, checkedGoogle: false, notified: false, cancelled: false, synced: didSync };
  }

  log(`Checking ${rows.length} reviews against Google...`);
  const removed: ReviewRow[] = [];
  let unknown = 0;
  let checked = 0;
  let cancelled = false;
  await prepareChecker(opts.checker, rows);
  state.phase = "checking";
  state.sync = null;
  state.reviewsTotal = rows.length;
  state.totalLocations = new Set(rows.map((r) => r.location)).size;
  // Several reviews at once when the source allows it (see ReviewChecker.concurrency). A review
  // the first check finds removed is not recorded yet: it is set aside and checked again once
  // every review has had its first check, after a single wait, instead of each one holding up
  // the run for the whole delay. Whatever stops the run (a cancel, a database error, a checker
  // that crashes), what was already found is still confirmed and sent below before the error is
  // passed on.
  const concurrency = Math.max(1, Math.floor(opts.checker.concurrency ?? 1));
  if (concurrency > 1) log(`Checking up to ${concurrency} reviews at a time.`);
  const checker = opts.checker;
  const record = async (row: ReviewRow, result: CheckResult) => {
    await opts.repo.recordCheck(row, result);
    if (result.status === "REVIEW_REMOVED") removed.push(row);
    if (result.status === "UNKNOWN") unknown++;
  };
  // A location is done once all of its reviews are; locations are marked done in run order.
  const locations = [...new Set(rows.map((r) => r.location))];
  const left = new Map<string | null, number>();
  for (const r of rows) left.set(r.location, (left.get(r.location) ?? 0) + 1);
  const suspects: ReviewRow[] = [];
  let lastSuspectAt = 0;
  let failure: unknown = null;
  try {
    await inParallel(
      rows,
      concurrency,
      async (row) => {
        state.location = row.location;
        state.reviewsDone = checked;
        emit();
        const first = await safeCheck(checker, row);
        if (first.status === "REVIEW_REMOVED") {
          suspects.push(row);
          lastSuspectAt = Date.now();
        } else await record(row, first);
        checked++;
        left.set(row.location, (left.get(row.location) ?? 1) - 1);
        while (state.doneLocations.length < locations.length && left.get(locations[state.doneLocations.length]) === 0) state.doneLocations.push(locations[state.doneLocations.length]);
        if (checked % 50 === 0) log(`...${checked}/${rows.length}`);
        await sleep(opts.checkDelayMs);
      },
      () => {
        if (!cancelled && opts.isCancelled?.()) cancelled = true;
        return cancelled;
      },
    );
  } catch (e) {
    failure = e;
  }

  if (suspects.length) {
    state.confirming = suspects.length;
    state.reviewsDone = checked;
    emit();
    log(`Checking ${suspects.length} possible removal(s) a second time...`);
    await sleep(opts.removalRecheckDelayMs - (Date.now() - lastSuspectAt));
    try {
      await inParallel(suspects, concurrency, async (row) => record(row, await confirmRemoval(checker, row)));
    } catch (e) {
      failure ??= e;
    }
  }

  if (failure) log(`Stopped by an error after ${checked} of ${rows.length} reviews; sending the removals found so far.`);
  else if (cancelled) log(`Cancelled after ${checked} of ${rows.length} reviews.`);
  else if (opts.retireAfterRun) await opts.repo.setMonitoringActive(touchedIds, false);

  // Removals are sent even when the run was cancelled or crashed. The digest covers every removal
  // not yet notified (also ones left unsent by an earlier crash, restart or failed send) and marks
  // them sent, so nothing is alerted twice. A failed send is recorded and retried by the next run
  // and when the app starts.
  let notified = false;
  if (opts.notifier) {
    try {
      const sent = await notifyPending(opts.repo, opts.notifier, { stopCheckingAfterNotify: !opts.keepCheckingRemoved });
      notified = sent.sent > 0;
    } catch (e) {
      if (!failure) throw e;
      log(`Could not send the removal alert either: ${(e as Error).message}`);
    }
  }
  if (failure) throw failure;

  return {
    tasksScanned: sync.tasksScanned,
    reviewsFound: sync.reviewsFound,
    checked,
    removed: removed.length,
    unknown,
    checkedGoogle: true,
    notified,
    cancelled,
    synced: didSync,
  };
}

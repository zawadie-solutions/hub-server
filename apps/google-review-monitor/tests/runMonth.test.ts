import { describe, expect, it } from "vitest";
import type { AsanaClient } from "../src/asana/client";
import { syncAsana } from "../src/asana/sync";
import { inParallel, type RunProgress, runMonthCheck, selectForRun } from "../src/monitor/runMonth";
import { buildRemovalMessage } from "../src/notify/message";
import { sendLeftoverRemovals } from "../src/notify/service";
import { workedOnBy } from "../src/types";
import type { CheckResult, ReviewChecker } from "../src/types";
import { fakeAsana, fakeChecker, fakeNotifier, makeRepo, settings } from "./helpers";

const EXISTS = { status: "REVIEW_EXISTS" } as const;
const REMOVED = { status: "REVIEW_REMOVED" } as const;
const link = (n: number) => `Reviewer: R${n}\nhttps://maps.app.goo.gl/abc${n}`;

/** Two locations, deliberately out of alphabetical order in Asana: B (2 reviews) then A (1 review). */
const tree = fakeAsana([
  { month: "October", location: "Location B", reviews: [{ gid: "b1", name: "b1", notes: link(1) }, { gid: "b2", name: "b2", notes: link(2) }] },
  { month: "October", location: "Location A", reviews: [{ gid: "a1", name: "a1", notes: link(3) }] },
]) as unknown as AsanaClient;

async function run(over: Partial<Parameters<typeof runMonthCheck>[0]> = {}) {
  const { repo } = await makeRepo();
  const notifier = fakeNotifier();
  const states: RunProgress[] = [];
  const result = await runMonthCheck({
    projectGid: "p1",
    client: tree,
    asanaSettings: settings,
    repo,
    checker: fakeChecker(EXISTS),
    notifier,
    checkDelayMs: 0,
    removalRecheckDelayMs: 0,
    retireAfterRun: true,
    onState: (p) => states.push(p),
    ...over,
  });
  return { repo, notifier, states, result };
}

describe("runMonthCheck progress and cancel", () => {
  it("reports syncing, then each location in alphabetical order with what is already done", async () => {
    const { states, result } = await run();
    expect(result).toMatchObject({ checked: 3, cancelled: false });
    expect(states[0]).toMatchObject({ phase: "syncing", location: null });
    const checking = states.filter((s) => s.phase === "checking");
    expect(checking.map((s) => [s.location, s.reviewsDone, s.doneLocations])).toEqual([
      ["Location A", 0, []],
      ["Location B", 1, ["Location A"]],
      ["Location B", 2, ["Location A"]],
    ]);
    expect(checking[0]).toMatchObject({ totalLocations: 2, reviewsTotal: 3 });
  });

  it("cancel stops before the next review, keeps what was checked, does not retire, but still notifies what it found", async () => {
    const checker = fakeChecker(REMOVED);
    const { repo, notifier, result } = await run({
      checker,
      // The Asana sync polls this too, so go by the checker: once one review has been checked, cancel.
      isCancelled: () => checker.calls > 0,
    });
    expect(result).toMatchObject({ checked: 1, removed: 1, cancelled: true, notified: true });
    expect(notifier.send).toHaveBeenCalledTimes(1);
    const rows = await repo.all();
    const removed = rows.filter((r) => r.status === "REVIEW_REMOVED");
    expect(removed.length).toBe(1);
    expect(removed[0].notification_sent).toBeTruthy();
    expect(rows.filter((r) => r.status !== "REVIEW_REMOVED").every((r) => r.monitoring_active)).toBe(true);
  });

  it("without a cancel, a finished run still retires and notifies as before", async () => {
    const { repo, notifier, result } = await run({ checker: fakeChecker(REMOVED) });
    expect(result).toMatchObject({ checked: 3, removed: 3, cancelled: false, notified: true });
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect((await repo.all()).every((r) => !r.monitoring_active && r.notification_sent)).toBe(true);
  });

  it("a cancelled run with nothing removed sends nothing", async () => {
    const { notifier, result } = await run({ isCancelled: () => true });
    expect(result).toMatchObject({ checked: 0, cancelled: true, notified: false });
    expect(notifier.send).not.toHaveBeenCalled();
  });
});

describe("checking faster: several at once, removals confirmed together", () => {
  /** A checker that answers per review link, takes `ms` per call, and records the most calls running at once. */
  function slowChecker(answer: (url: string, call: number) => CheckResult, ms: number, concurrency?: number) {
    const c = {
      concurrency,
      calls: 0,
      running: 0,
      most: 0,
      async checkReview(r: { googleReviewUrl: string }) {
        const call = ++c.calls;
        c.running++;
        c.most = Math.max(c.most, c.running);
        await new Promise((res) => setTimeout(res, ms));
        c.running--;
        return answer(r.googleReviewUrl, call);
      },
    };
    return c as ReviewChecker & typeof c;
  }

  it("inParallel never runs more than n at once, does every item, and stops taking new ones on stop", async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    await inParallel([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      done.push(n);
    });
    expect(most).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const started: number[] = [];
    await inParallel([1, 2, 3, 4], 1, async (n) => void started.push(n), () => started.length >= 2);
    expect(started).toEqual([1, 2]);
    await expect(inParallel([1, 2], 2, async (n) => { if (n === 2) throw new Error("boom"); })).rejects.toThrow("boom");
  });

  it("a source that allows it is checked several reviews at a time, with the same results", async () => {
    const checker = slowChecker(() => EXISTS, 20, 3);
    const { result, repo } = await run({ checker });
    expect(checker.most).toBe(3);
    expect(result).toMatchObject({ checked: 3, removed: 0, unknown: 0 });
    expect((await repo.all()).every((r) => r.status === "REVIEW_EXISTS")).toBe(true);
  });

  it("a source that does not say is still checked one at a time", async () => {
    const checker = slowChecker(() => EXISTS, 5);
    await run({ checker });
    expect(checker.most).toBe(1);
  });

  it("possible removals wait once together, not once each, and only a second REMOVED confirms one", async () => {
    // abc1 removed both times; abc2 removed then back; abc3 always there.
    const checker = slowChecker((url, call) => (url.endsWith("abc1") || (url.endsWith("abc2") && call <= 3) ? REMOVED : EXISTS), 1);
    const states: RunProgress[] = [];
    let confirmingAt = 0;
    const { result, repo, notifier } = await run({ checker, removalRecheckDelayMs: 1000, onState: (p) => { states.push(p); if (p.confirming && !confirmingAt) confirmingAt = Date.now(); } });
    const waited = Date.now() - confirmingAt;
    expect(waited).toBeGreaterThanOrEqual(900);
    expect(waited).toBeLessThan(1900); // one wait, not two
    expect(checker.calls).toBe(5); // three first checks, two second checks
    expect(result).toMatchObject({ checked: 3, removed: 1 });
    const by = new Map((await repo.all()).map((r) => [r.google_review_url.slice(-4), r.status]));
    expect([by.get("abc1"), by.get("abc2"), by.get("abc3")]).toEqual(["REVIEW_REMOVED", "REVIEW_EXISTS", "REVIEW_EXISTS"]);
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toMatchObject({ confirming: 2, reviewsDone: 3 });
  });
});

describe("removal alerts survive a crash", () => {
  it("a run that crashes part-way still sends the removals it had found, then reports the error", async () => {
    const { repo } = await makeRepo();
    const record = repo.recordCheck.bind(repo);
    let n = 0;
    repo.recordCheck = async (...a: Parameters<typeof record>) => {
      if (++n === 2) throw new Error("database went away");
      return record(...a);
    };
    const notifier = fakeNotifier();
    await expect(
      runMonthCheck({ projectGid: "p1", client: tree, asanaSettings: settings, repo, checker: fakeChecker(REMOVED), notifier, checkDelayMs: 0, removalRecheckDelayMs: 0, retireAfterRun: true }),
    ).rejects.toThrow("database went away");
    expect(notifier.send).toHaveBeenCalledTimes(1);
    const removed = (await repo.all()).filter((r) => r.status === "REVIEW_REMOVED");
    expect(removed.length).toBe(1);
    expect(removed[0].notification_sent).toBeTruthy();
    expect((await repo.all()).filter((r) => r.status !== "REVIEW_REMOVED").every((r) => r.monitoring_active)).toBe(true); // a crashed run does not retire
  });

  it("a crash where the alert cannot be sent either keeps the removal pending and reports the original error", async () => {
    const { repo } = await makeRepo();
    const record = repo.recordCheck.bind(repo);
    let n = 0;
    repo.recordCheck = async (...a: Parameters<typeof record>) => {
      if (++n === 2) throw new Error("database went away");
      return record(...a);
    };
    const notifier = fakeNotifier(99);
    await expect(
      runMonthCheck({ projectGid: "p1", client: tree, asanaSettings: settings, repo, checker: fakeChecker(REMOVED), notifier, checkDelayMs: 0, removalRecheckDelayMs: 0, retireAfterRun: true }),
    ).rejects.toThrow("database went away");
    expect((await repo.pendingNotifications()).length).toBe(1);
  });

  it("a removal left unsent by an earlier crash goes out with the next run, even one that checks nothing new", async () => {
    const { repo, notifier } = await run({ checker: fakeChecker(REMOVED), notifier: null });
    expect((await repo.pendingNotifications()).length).toBe(3);
    const next = fakeNotifier();
    const result = await runMonthCheck({ projectGid: "p1", client: tree, asanaSettings: settings, repo, checker: fakeChecker(EXISTS), notifier: next, checkDelayMs: 0, removalRecheckDelayMs: 0, retireAfterRun: false, useStored: true, only: () => false });
    expect(result).toMatchObject({ removed: 0, notified: true });
    expect(next.send).toHaveBeenCalledTimes(1);
    expect(notifier.send).not.toHaveBeenCalled();
    expect((await repo.pendingNotifications()).length).toBe(0);
  });

  it("when the app starts, removals left unsent are sent and logged; a failed send stays pending", async () => {
    const { repo } = await run({ checker: fakeChecker(REMOVED), notifier: null });
    const down = fakeNotifier(99);
    expect(await sendLeftoverRemovals(repo, down, { stopCheckingAfterNotify: true })).toMatchObject({ sent: 0, failed: 3 });
    expect((await repo.pendingNotifications()).length).toBe(3);

    const up = fakeNotifier();
    expect(await sendLeftoverRemovals(repo, up, { stopCheckingAfterNotify: true })).toMatchObject({ sent: 3, failed: 0 });
    expect(up.send).toHaveBeenCalledTimes(1);
    expect((await repo.pendingNotifications()).length).toBe(0);
    expect(await sendLeftoverRemovals(repo, up, { stopCheckingAfterNotify: true })).toMatchObject({ sent: 0 });
    expect(up.send).toHaveBeenCalledTimes(1);
  });
});

describe("who is working on a dispute (from Asana)", () => {
  const people = fakeAsana([
    {
      month: "October",
      location: "Location A",
      assignee: "Lena Fischer",
      reviews: [
        { gid: "a1", name: "a1", notes: link(1), assignee: "Priya Nair" },
        { gid: "a2", name: "a2", notes: link(2) },
      ],
    },
    { month: "October", location: "Location B", reviews: [{ gid: "b1", name: "b1", notes: link(3) }] },
  ]) as unknown as AsanaClient;

  it("sync stores the dispute's assignee and the location's assignee, and a re-sync picks up a change", async () => {
    const { repo } = await makeRepo();
    await syncAsana(people, repo, settings);
    const by = new Map((await repo.all()).map((r) => [r.asana_task_id, r]));
    expect([by.get("a1")?.assignee_name, by.get("a1")?.location_assignee_name]).toEqual(["Priya Nair", "Lena Fischer"]);
    expect([by.get("a2")?.assignee_name, by.get("a2")?.location_assignee_name]).toEqual([null, "Lena Fischer"]);
    expect([by.get("b1")?.assignee_name, by.get("b1")?.location_assignee_name]).toEqual([null, null]);
    expect([workedOnBy(by.get("a1")!), workedOnBy(by.get("a2")!), workedOnBy(by.get("b1")!)]).toEqual(["Priya Nair", "Lena Fischer", null]);

    const reassigned = fakeAsana([{ month: "October", location: "Location A", assignee: "Omar Haddad", reviews: [{ gid: "a2", name: "a2", notes: link(2) }] }]) as unknown as AsanaClient;
    await syncAsana(reassigned, repo, settings);
    expect((await repo.all()).find((r) => r.asana_task_id === "a2")?.location_assignee_name).toBe("Omar Haddad");
  });

  it("the removal alert shows location, reviewer, who worked on it and both links, but no rating", async () => {
    const { repo } = await makeRepo();
    await syncAsana(people, repo, settings);
    const msg = buildRemovalMessage(await repo.all());
    expect(msg.text).toMatch(/Location: Location A\nReviewer: R1\nWorked on by: \S.*\nAsana task: https:\/\/app\.asana\.com\/\S+\nGoogle review: https:\/\/maps\.app\.goo\.gl\/abc1/);
    for (const body of [msg.text, msg.html]) expect(body).not.toContain("Rating");
  });
});

describe('reviews already tagged "Successfully removed" in Asana', () => {
  const tagged = fakeAsana([
    {
      month: "October",
      location: "Location A",
      reviews: [
        { gid: "t1", name: "t1", notes: link(1), tags: ["Successfully removed"] },
        { gid: "t2", name: "t2", notes: link(2), tags: ["Not removed"] },
        { gid: "t3", name: "t3", notes: link(3) },
      ],
    },
  ]) as unknown as AsanaClient;

  it("sync records the tag, and a re-sync picks up a newly added one", async () => {
    const { repo } = await makeRepo();
    await syncAsana(tagged, repo, settings);
    const by = new Map((await repo.all()).map((r) => [r.asana_task_id, !!r.asana_tagged_removed]));
    expect([by.get("t1"), by.get("t2"), by.get("t3")]).toEqual([true, false, false]);

    const later = fakeAsana([{ month: "October", location: "Location A", reviews: [{ gid: "t3", name: "t3", notes: link(3), tags: ["successfully removed "] }] }]) as unknown as AsanaClient;
    await syncAsana(later, repo, settings);
    expect(!!(await repo.all()).find((r) => r.asana_task_id === "t3")?.asana_tagged_removed).toBe(true);
  });

  it("are never sent in a removal alert, even when found removed", async () => {
    const { repo, notifier, result } = await run({ client: tagged, checker: fakeChecker(REMOVED) });
    expect(result).toMatchObject({ removed: 3, notified: true });
    expect(notifier.send).toHaveBeenCalledTimes(1);
    const sent = (notifier.send.mock.calls[0] as unknown as [{ text: string }])[0].text;
    expect(sent).toContain("Reviewer: R2");
    expect(sent).toContain("Reviewer: R3");
    expect(sent).not.toContain("Reviewer: R1");
    expect((await repo.pendingNotifications()).length).toBe(0);
  });

  it("a run where every removal is already tagged sends nothing", async () => {
    const allTagged = fakeAsana([{ month: "October", location: "Location A", reviews: [{ gid: "t1", name: "t1", notes: link(1), tags: ["Successfully removed"] }] }]) as unknown as AsanaClient;
    const { notifier, result } = await run({ client: allTagged, checker: fakeChecker(REMOVED) });
    expect(result).toMatchObject({ removed: 1, notified: false });
    expect(notifier.send).not.toHaveBeenCalled();
  });
});

describe("run options: checking only part of the month", () => {
  const rows = [
    { id: 1, location: "A" }, { id: 2, location: "A" }, { id: 3, location: "A" },
    { id: 4, location: "B" }, { id: 5, location: "B" },
    { id: 6, location: "C" },
    { id: 7, location: null },
  ];
  const ids = (r: { id: number }[]) => r.map((x) => x.id);

  it("no selection, or a number at least as large as the month, checks everything", () => {
    expect(selectForRun(rows)).toBe(rows);
    expect(selectForRun(rows, { from: "first", count: 7 })).toBe(rows);
    expect(selectForRun(rows, { from: "last", count: 99 })).toBe(rows);
  });

  it("first N takes from the top and finishes the location it lands in", () => {
    expect(ids(selectForRun(rows, { from: "first", count: 1 }))).toEqual([1, 2, 3]); // A is not split
    expect(ids(selectForRun(rows, { from: "first", count: 3 }))).toEqual([1, 2, 3]); // lands exactly on a boundary
    expect(ids(selectForRun(rows, { from: "first", count: 4 }))).toEqual([1, 2, 3, 4, 5]);
  });

  it("last N takes from the bottom, keeps run order, and finishes the location it lands in", () => {
    expect(ids(selectForRun(rows, { from: "last", count: 1 }))).toEqual([7]);
    expect(ids(selectForRun(rows, { from: "last", count: 2 }))).toEqual([6, 7]);
    expect(ids(selectForRun(rows, { from: "last", count: 3 }))).toEqual([4, 5, 6, 7]); // B is not split
  });

  it("a limited run syncs the whole month but checks only the chosen reviews", async () => {
    const { repo, result, states } = await run({ select: { from: "first", count: 1 } });
    expect(result).toMatchObject({ reviewsFound: 3, checked: 1, cancelled: false }); // Location A has one review
    const all = await repo.all();
    expect(all.length).toBe(3);
    expect(all.filter((r) => r.last_checked_at !== null).map((r) => r.location)).toEqual(["Location A"]);
    expect(states.filter((s) => s.phase === "checking").at(-1)).toMatchObject({ reviewsTotal: 1, totalLocations: 1 });
  });
});

describe("skipping the Asana sync when the month was synced recently", () => {
  const base = { projectGid: "p1", asanaSettings: settings, notifier: null, checkDelayMs: 0, removalRecheckDelayMs: 0, retireAfterRun: false };
  const asanaDown = { sections: async () => { throw new Error("Asana must not be read"); } } as unknown as AsanaClient;

  it("a fresh sync is reused, an old one is not, and the last-synced time only moves when Asana was read", async () => {
    const { repo, db } = await makeRepo();
    await repo.noteAsanaProjectSeen("p1", "October");
    const first = await runMonthCheck({ ...base, client: tree, repo, checker: fakeChecker(EXISTS), skipSyncIfSyncedWithinMs: 3_600_000 });
    expect(first).toMatchObject({ synced: true, checked: 3 }); // never synced before, so it syncs
    const syncedAt = (await repo.listAsanaProjects())[0].last_synced_at;
    expect(syncedAt).not.toBeNull();

    const states: RunProgress[] = [];
    const second = await runMonthCheck({ ...base, client: asanaDown, repo, checker: fakeChecker(EXISTS), skipSyncIfSyncedWithinMs: 3_600_000, onState: (p) => states.push(p) });
    expect(second).toMatchObject({ synced: false, checked: 3, reviewsFound: 3 });
    expect(states.at(-1)?.syncedMinutesAgo).toBe(0);
    await repo.finishAsanaRun("p1", { ok: true, reviewCount: 3, synced: false });
    expect((await repo.listAsanaProjects())[0].last_synced_at).toEqual(syncedAt);

    // older than the window, or no window given: Asana is read again
    await db.query("UPDATE asana_month_projects SET last_synced_at = now(3) - INTERVAL 2 HOUR WHERE project_gid = 'p1'");
    await expect(runMonthCheck({ ...base, client: asanaDown, repo, checker: fakeChecker(EXISTS), skipSyncIfSyncedWithinMs: 3_600_000 })).rejects.toThrow("Asana must not be read");
    await repo.markSynced("p1");
    await expect(runMonthCheck({ ...base, client: asanaDown, repo, checker: fakeChecker(EXISTS) })).rejects.toThrow("Asana must not be read");
  });
});

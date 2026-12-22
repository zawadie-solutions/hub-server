"use strict";
// Screens of the BAM Design Checker. Everything from people or the AI is put on screen as text, never as HTML.

const AREAS = ["Logo", "Clear space", "Colour", "Typography", "Voice", "Trademarks", "AI content", "Legibility", "Safe zones", "Other"];
const VERDICTS = { aligned: ["Aligned", "ok", "✓"], partial: ["Partially aligned", "warn", "!"], non_aligned: ["Non-aligned", "bad", "✕"] };
const OUTCOMES = { passed: ["Passed", "ok", "✓"], warning: ["Warning", "warn", "!"], fail: ["Fix", "bad", "✕"], cant_tell: ["Could not tell", "warn", "?"], not_applicable: ["Does not apply", "plain", "–"] };

const view = document.getElementById("view");
let me = null;
let screen = 0; // bumps on every navigation so a slow request never draws over a newer screen

/** el("div", {class: "x", onclick}, child, "text") */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

async function api(path, options = {}) {
  if (options.json !== undefined) options = { ...options, body: JSON.stringify(options.json), headers: { "Content-Type": "application/json" } };
  let res;
  try {
    res = await fetch(`api${path}`, options);
  } catch {
    throw new Error("No connection. Check your network and try again.");
  }
  if (!res.headers.get("content-type")?.includes("json")) throw new Error("Your session may have ended. Reload the page and sign in again.");
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

const name = (email) => (email || "").split("@")[0].split(/[._-]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
const day = (value) => new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const when = (value) => new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const tag = ([label, tone, icon]) => el("span", { class: `tag ${tone}` }, el("span", { "aria-hidden": "true" }, icon), label);
const note = (tone, text) => el("div", { class: `note note-${tone}`, role: tone === "error" ? "alert" : "status" }, text);
const button = (label, props = {}, style = "btn-primary") => el("button", { type: "button", class: `btn ${style}`, ...props }, label);

function confirmDialog(title, text, yes) {
  const dialog = document.getElementById("confirm");
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-text").textContent = text;
  document.getElementById("confirm-yes").textContent = yes;
  dialog.showModal();
  // Answer from the click itself: a page in the background may get the dialog's close event late.
  return new Promise((resolve) => {
    dialog.onclick = (e) => { const choice = e.target.closest("button"); if (choice) resolve(choice.value === "yes"); };
    dialog.oncancel = () => resolve(false); // Escape
  });
}

const BLOCKED = {
  no_rules: "No guideline rules are published yet. The guideline manager or an admin needs to upload the guideline on the Rules tab and publish it.",
  budget: "The monthly AI limit has been reached. New checks will be available next month.",
  no_ai: "The AI service is not set up yet. Ask an admin.",
};

/* ---------- new check ---------- */

async function newCheck(current) {
  me = await api("/me");
  if (current !== screen) return;
  let file = null;
  let format = me.formats[0]?.id;
  let busy = false;
  let preview = null;
  const message = el("div", {});
  const drop = el("div", { class: "drop" });
  const submit = button("Check design", { onclick: run });
  const input = el("input", { type: "file", accept: "image/png,image/jpeg", hidden: true, onchange: () => choose(input.files[0]) });

  function choose(picked) {
    if (!picked || busy) return;
    message.replaceChildren();
    if (!["image/png", "image/jpeg"].includes(picked.type) || picked.size > 10 * 1024 * 1024) {
      message.replaceChildren(note("error", `${picked.name} is not supported or is larger than 10 MB. Choose one PNG or JPG image.`));
      return;
    }
    file = picked;
    draw();
  }

  function draw() {
    if (preview) URL.revokeObjectURL(preview);
    preview = file ? URL.createObjectURL(file) : null;
    drop.replaceChildren(...(file
      ? [el("img", { src: preview, alt: "Chosen design" }), el("p", { class: "muted" }, `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`),
        button("Remove", { onclick: () => { file = null; input.value = ""; draw(); }, disabled: busy }, "btn-ghost")]
      : [el("strong", {}, "Drop a PNG or JPG here, or choose a file"), el("p", { class: "muted" }, "One image, up to 10 MB"),
        button("Choose a file", { onclick: () => input.click(), disabled: Boolean(me.blocked) }, "btn-secondary")]));
    submit.disabled = busy || !file || Boolean(me.blocked);
    submit.textContent = busy ? "Checking…" : "Check design";
  }

  async function run() {
    busy = true;
    draw();
    message.replaceChildren(note("info", "Checking against the brand guidelines. This can take up to a minute."));
    const body = new FormData();
    body.append("format", format);
    body.append("file", file);
    try {
      const { id } = await api("/checks", { method: "POST", body });
      if (current === screen) location.hash = `#/check/${id}`;
    } catch (err) {
      busy = false;
      draw();
      message.replaceChildren(note("error", err.message));
    }
  }

  drop.addEventListener("dragover", (e) => { e.preventDefault(); if (!me.blocked) drop.classList.add("is-over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("is-over"); if (!me.blocked) choose(e.dataTransfer.files[0]); });

  const shape = ([w, h]) => el("span", { class: "shape", "aria-hidden": "true" }, el("span", { style: `width:${w >= h ? 34 : Math.round((34 * w) / h)}px;height:${h >= w ? 34 : Math.round((34 * h) / w)}px` }));
  const formats = el("fieldset", { class: "formats" }, el("legend", {}, "Format"), me.formats.map((f) =>
    el("label", { class: "format" },
      el("input", { type: "radio", name: "format", value: f.id, checked: f.id === format, onchange: () => { format = f.id; } }),
      shape(f.sizes[0]),
      el("span", {}, el("strong", {}, f.name), el("span", { class: "muted" }, f.sizes.map(([w, h]) => `${w}×${h}`).join(" or "))))));

  draw();
  view.replaceChildren(el("div", { class: "stack" },
    me.blocked && note("warn", BLOCKED[me.blocked]),
    el("div", { class: "split" },
      el("div", { class: "stack" }, drop, input, message),
      el("div", { class: "stack" }, me.formats.length ? formats : null, submit, el("p", { class: "muted" }, "Advice only. A person makes the final decision.")))));
}

/* ---------- result and peer review ---------- */

/** Only a failed required rule is a fix; a failed advisory rule is a warning. */
const bucket = (r) => (r.outcome === "fail" ? (r.required ? "fix" : "warning") : r.outcome === "cant_tell" ? "look" : r.outcome);

function counts(results) {
  const n = (kind) => results.filter((r) => bucket(r) === kind).length;
  return [["fix", "fixes", n("fix")], ["warning", "warnings", n("warning")], ["to check by eye", "to check by eye", n("look")], ["passed", "passed", n("passed")]]
    .map(([one, many, count]) => `${count} ${count === 1 ? one : many}`).join(", ");
}

function summaryText(check) {
  const lines = [`BAM Design Checker: ${VERDICTS[check.verdict][0]}`, `${check.fileName} · ${check.format} · ${check.width}×${check.height}`,
    `Checked by ${name(check.by)} on ${day(check.createdAt)} against rules version ${check.rulesVersion}`, counts(check.results)];
  for (const [title, kind] of [["Fix before publishing", "fix"], ["Warnings", "warning"], ["Check by eye", "look"]]) {
    const found = check.results.filter((r) => bucket(r) === kind);
    if (found.length) lines.push("", title, ...found.map((r) => `- [${r.area}] ${r.text}\n  Seen: ${r.seen}\n  How to fix: ${r.fix}`));
  }
  lines.push("", "Advice only. A person makes the final decision.");
  return lines.join("\n");
}

const finding = (r) => el("article", { class: "finding" },
  el("header", {}, el("h3", {}, r.area), tag(OUTCOMES[r.outcome === "fail" && !r.required ? "warning" : r.outcome])),
  el("p", {}, r.text),
  r.seen && el("p", {}, el("strong", {}, "What we saw"), r.seen),
  r.outcome !== "passed" && r.fix && el("p", {}, el("strong", {}, "How to fix"), r.fix));

function groups(results) {
  const pick = (kind) => results.filter((r) => bucket(r) === kind);
  const open = (title, list) => list.length ? el("section", { class: "group" }, el("h2", {}, `${title} (${list.length})`), el("div", { class: "stack" }, list.map(finding))) : null;
  const closed = (title, list) => list.length ? el("details", { class: "group" }, el("summary", {}, `${title} (${list.length})`), el("div", { class: "stack" }, list.map(finding))) : null;
  return [open("Fix before publishing", pick("fix")), open("Warnings", pick("warning")), open("Check by eye", pick("look")), closed("Passed", pick("passed")), closed("Does not apply", pick("not_applicable"))];
}

async function checkDetail(current, id) {
  const check = await api(`/checks/${encodeURIComponent(id)}`);
  if (current !== screen) return;
  const [label, tone, icon] = VERDICTS[check.verdict];
  const status = el("div", {});
  const comment = el("textarea", { class: "input", id: "comment", maxlength: "2000", placeholder: "Add a peer review note" });

  async function copy() {
    try {
      await navigator.clipboard.writeText(summaryText(check));
      status.replaceChildren(note("info", "Summary copied."));
    } catch {
      status.replaceChildren(note("error", "Your browser did not allow copying. Use Download summary."));
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([summaryText(check)], { type: "text/plain" }));
    el("a", { href: url, download: `design-check-${check.id}.txt` }).click();
    URL.revokeObjectURL(url);
  }
  async function addComment(event) {
    event.preventDefault();
    try {
      await api(`/checks/${check.id}/comments`, { method: "POST", json: { text: comment.value } });
      route();
    } catch (err) {
      status.replaceChildren(note("error", err.message));
    }
  }
  async function remove() {
    if (!await confirmDialog("Delete this check?", "This permanently removes the check and its comments. It cannot be undone.", "Delete check")) return;
    try {
      await api(`/checks/${check.id}`, { method: "DELETE" });
      location.hash = "#/history";
    } catch (err) {
      status.replaceChildren(note("error", err.message));
    }
  }

  view.replaceChildren(el("div", { class: "stack" },
    el("div", { class: "actions" }, el("a", { href: "#/history" }, "← Back to history"), el("span", { class: "muted" }, `Checked by ${name(check.by)} on ${when(check.createdAt)}`)),
    el("div", { class: "split" },
      el("div", { class: "panel stack preview" },
        el("img", { src: `api/checks/${check.id}/image`, alt: `The checked design, ${check.fileName}` }),
        el("p", { class: "muted" }, `${check.fileName} · ${check.format} · ${check.width}×${check.height} px`)),
      el("div", { class: "stack" },
        el("div", { class: `verdict ${tone}` }, el("h2", {}, el("span", { "aria-hidden": "true" }, icon), label), el("p", {}, counts(check.results))),
        el("div", { class: "actions" },
          el("a", { class: "btn btn-primary", href: "#/new" }, "Check another design"),
          button("Copy summary", { onclick: copy }, "btn-secondary"),
          button("Download summary", { onclick: download }, "btn-ghost"),
          check.canDelete && button("Delete check", { onclick: remove }, "btn-ghost btn-danger")),
        status,
        groups(check.results),
        el("p", { class: "muted" }, `Checked against rules version ${check.rulesVersion}. Advice only.`))),
    el("section", { class: "panel" },
      el("h2", { class: "panel-title" }, "Peer review"),
      check.comments.length ? check.comments.map((c) => el("div", { class: "comment" }, el("strong", {}, name(c.by)), " ", el("span", { class: "muted" }, when(c.createdAt)), el("p", {}, c.text))) : el("p", { class: "muted" }, "No comments yet."),
      el("form", { class: "stack", onsubmit: addComment, style: "margin-top:14px" },
        el("label", { class: "field", for: "comment" }, "Your note", comment),
        el("div", {}, el("button", { class: "btn btn-primary", type: "submit" }, "Add comment"))))));
}

/* ---------- history ---------- */

const historyFilter = { mine: false, verdict: "" };

async function history(current) {
  const { checks } = await api(`/checks?mine=${historyFilter.mine ? 1 : 0}&verdict=${historyFilter.verdict}`);
  if (current !== screen) return;
  const filtered = historyFilter.mine || historyFilter.verdict;
  view.replaceChildren(
    el("div", { class: "filters" },
      el("div", { class: "tabs", role: "group", "aria-label": "Whose checks" }, [["All checks", false], ["Mine", true]].map(([label, mine]) =>
        button(label, { "aria-pressed": String(historyFilter.mine === mine), onclick: () => { historyFilter.mine = mine; route(); } }, historyFilter.mine === mine ? "btn-secondary btn-sm" : "btn-ghost btn-sm"))),
      el("label", { class: "actions muted" }, "Verdict",
        el("select", { class: "input", onchange: (e) => { historyFilter.verdict = e.target.value; route(); } },
          [["", "All verdicts"], ...Object.entries(VERDICTS).map(([k, v]) => [k, v[0]])].map(([value, label]) => el("option", { value, selected: value === historyFilter.verdict }, label))))),
    checks.length
      ? el("div", { class: "rows" }, checks.map((c) => el("a", { class: "row", href: `#/check/${c.id}` },
        el("img", { src: `api/checks/${c.id}/image`, alt: "", loading: "lazy" }),
        el("span", { style: "min-width:0" }, el("strong", {}, c.fileName), el("span", { class: "muted" }, `${c.format} · ${name(c.by)} · ${day(c.createdAt)}`)),
        el("span", { class: "side" }, tag(VERDICTS[c.verdict]), el("span", { class: "muted" }, `${c.comments} ${c.comments === 1 ? "comment" : "comments"}`)))))
      : el("div", { class: "empty-state" },
        el("div", { class: "empty-state-title" }, filtered ? "No checks match these filters" : "No checks yet"),
        el("p", {}, filtered ? "Change the filters to see more." : "Upload a draft graphic to run the team's first check."),
        el("p", { style: "margin-top:14px" }, el("a", { class: "btn btn-primary", href: "#/new" }, "New check"))));
}

/* ---------- rules ---------- */

function published(data) {
  if (!data.published) {
    return el("div", { class: "empty-state" }, el("div", { class: "empty-state-title" }, "No rules published yet"), el("p", {}, "The guideline manager or an admin can upload a guideline."));
  }
  const { content, number, publishedAt, publishedBy } = data.published;
  return el("div", { class: "stack" },
    el("p", { class: "muted" }, `Version ${number}, published ${day(publishedAt)} by ${name(publishedBy)}`),
    AREAS.map((area) => {
      const list = content.rules.filter((r) => r.area === area);
      return list.length ? el("section", { class: "panel", style: "margin:0" }, el("h2", { class: "panel-title" }, area),
        list.map((r) => el("div", { class: "comment actions", style: "justify-content:space-between" }, el("span", { style: "flex:1;min-width:200px" }, r.text), tag(r.required ? ["Required", "bad", "●"] : ["Advisory", "plain", "○"])))) : null;
    }),
    content.colors.length ? el("section", { class: "panel", style: "margin:0" }, el("h2", { class: "panel-title" }, "Colours"),
      el("div", { class: "swatches" }, content.colors.map((c) => el("div", { class: "swatch" }, el("i", { style: `background:${c.hex}` }), el("div", {}, el("strong", {}, c.name), el("br"), c.hex))))) : null,
    el("section", { class: "panel", style: "margin:0" }, el("h2", { class: "panel-title" }, "Sizes"),
      el("div", { class: "table-wrap" }, el("table", { class: "table" },
        el("thead", {}, el("tr", {}, ["Format", "Size (px)", "Keep clear"].map((h) => el("th", { scope: "col" }, h)))),
        el("tbody", {}, content.formats.map((f) => el("tr", {}, el("td", {}, f.name), el("td", {}, f.sizes.map(([w, h]) => `${w}×${h}`).join(" or ")),
          el("td", {}, f.safeTop || f.safeBottom ? `Top ${f.safeTop}%, bottom ${f.safeBottom}%` : "None"))))))));
}

function editor(content, status) {
  const rules = el("div", {});
  const colors = el("div", {});
  const formats = el("div", {});
  const removeButton = (label) => button("Remove", { "aria-label": `Remove ${label}`, onclick: (e) => e.target.parentElement.remove() }, "btn-ghost btn-sm btn-danger");
  const field = (props) => el("input", { class: "input", ...props });

  const ruleRow = (r = { area: "Other", text: "", required: true }) => el("div", { class: "edit-row" },
    el("select", { class: "input", "aria-label": "Area" }, AREAS.map((a) => el("option", { value: a, selected: a === r.area }, a))),
    el("textarea", { class: "input", "aria-label": "Rule", maxlength: "500", rows: "2" }, r.text),
    el("select", { class: "input", "aria-label": "Severity" }, el("option", { value: "1", selected: r.required }, "Required"), el("option", { value: "", selected: !r.required }, "Advisory")),
    removeButton("rule"));
  const colorRow = (c = { name: "", hex: "#000000" }) => {
    const hex = field({ value: c.hex, "aria-label": "Hex code", maxlength: "7" });
    const picker = el("input", { type: "color", value: c.hex.toLowerCase(), "aria-label": "Pick colour", oninput: (e) => { hex.value = e.target.value.toUpperCase(); } });
    return el("div", { class: "edit-color" }, picker, field({ value: c.name, "aria-label": "Colour name" }), hex, removeButton("colour"));
  };
  const formatRow = (f = { name: "", sizes: [], safeTop: 0, safeBottom: 0 }) => el("div", { class: "edit-format" },
    el("label", { class: "field" }, "Format name", field({ value: f.name })),
    el("label", { class: "field" }, "Sizes, for example 1080x1350", field({ value: f.sizes.map((s) => s.join("x")).join(", ") })),
    el("label", { class: "field" }, "Clear top %", field({ type: "number", min: "0", max: "45", value: String(f.safeTop) })),
    el("label", { class: "field" }, "Clear bottom %", field({ type: "number", min: "0", max: "45", value: String(f.safeBottom) })),
    removeButton("format"));

  rules.append(...content.rules.map(ruleRow));
  colors.append(...content.colors.map(colorRow));
  formats.append(...content.formats.map(formatRow));

  const read = () => ({
    rules: [...rules.children].map((row) => { const [area, text, severity] = row.querySelectorAll("select, textarea"); return { area: area.value, text: text.value, required: severity.value === "1" }; }),
    colors: [...colors.children].map((row) => { const [, label, hex] = row.querySelectorAll("input"); return { name: label.value, hex: hex.value }; }),
    formats: [...formats.children].map((row) => {
      const [label, sizes, top, bottom] = row.querySelectorAll("input");
      return { name: label.value, sizes: sizes.value.split(",").map((s) => s.trim().split(/[x×]/i).map(Number)), safeTop: top.value, safeBottom: bottom.value };
    }),
  });

  async function act(work, done) {
    try {
      await work();
      if (done) status.replaceChildren(note("info", done)); else route();
    } catch (err) {
      status.replaceChildren(note("error", err.message));
    }
  }
  const save = () => api("/rules/draft", { method: "PUT", json: read() });

  const section = (title, body, add) => el("div", { class: "stack" }, el("h3", {}, title), body, el("div", {}, button(`Add ${title.toLowerCase().replace(/s$/, "")}`, { onclick: () => body.append(add()) }, "btn-ghost btn-sm")));
  return el("div", { class: "stack" },
    section("Rules", rules, ruleRow), section("Colours", colors, colorRow), section("Sizes", formats, formatRow),
    el("div", { class: "actions" },
      button("Publish", {
        onclick: async () => {
          if (await confirmDialog("Publish this draft?", "New checks will use it at once. Earlier checks keep their version.", "Publish")) {
            act(async () => { await save(); await api("/rules/draft/publish", { method: "POST" }); });
          }
        },
      }),
      button("Save draft", { onclick: () => act(save, "Draft saved.") }, "btn-secondary"),
      button("Discard draft", {
        onclick: async () => {
          if (await confirmDialog("Discard this draft?", "Your changes to the draft are lost. Published rules stay.", "Discard draft")) act(() => api("/rules/draft", { method: "DELETE" }));
        },
      }, "btn-ghost")));
}

/** The current and old logos the AI compares every design with. Anyone can see them; managers and admins change them. */
function logosPanel(items, canEdit) {
  const status = el("div", {});
  const fail = (err) => status.replaceChildren(note("error", err.message));
  const card = (l) => el("figure", { class: "logo-card" },
    el("img", { src: `api/logos/${l.id}/image`, alt: `${l.kind === "old" ? "Old, not allowed" : "Current"}: ${l.label}` }),
    el("figcaption", {}, el("strong", {}, l.label), tag(l.kind === "old" ? ["Old, not allowed", "bad", "✕"] : ["Current", "ok", "✓"])),
    canEdit && button("Remove", {
      "aria-label": `Remove ${l.label}`,
      onclick: async () => {
        if (!await confirmDialog("Remove this logo?", "New checks will no longer compare designs with it.", "Remove")) return;
        try { await api(`/logos/${l.id}`, { method: "DELETE" }); route(); } catch (err) { fail(err); }
      },
    }, "btn-ghost btn-sm btn-danger"));

  const file = el("input", { type: "file", class: "input", accept: "image/png,image/jpeg,image/svg+xml", "aria-label": "Logo file" });
  const label = el("input", { class: "input", maxlength: "100", placeholder: "For example: Wordmark with brick icon", "aria-label": "Logo name" });
  const kind = el("select", { class: "input", "aria-label": "Kind" }, el("option", { value: "current" }, "Current logo (allowed)"), el("option", { value: "old" }, "Old logo (not allowed)"));
  const add = async () => {
    if (!file.files[0]) return fail(new Error("Choose a logo file first."));
    const body = new FormData();
    body.append("kind", kind.value);
    body.append("label", label.value);
    body.append("file", file.files[0]);
    try { await api("/logos", { method: "POST", body }); route(); } catch (err) { fail(err); }
  };
  return el("section", { class: "panel stack", style: "margin:0" },
    el("h2", { class: "panel-title", style: "margin:0" }, "Reference logos"),
    el("p", { class: "muted" }, "Every check shows the AI these logos, so it can tell the current logo from an old one. PNG, JPEG or SVG, up to 5 MB each, at most 8. They are stored in the database, not in the code."),
    items.length ? el("div", { class: "logo-grid" }, items.map(card)) : el("p", { class: "muted" }, "No reference logos yet. Checks will not be able to compare logos."),
    canEdit && el("div", { class: "stack" },
      el("div", { class: "logo-form" }, file, label, kind, button("Add logo", { onclick: add }, "btn-secondary")), status));
}

async function rulesScreen(current) {
  const [who, data, { logos }] = await Promise.all([api("/me"), api("/rules"), api("/logos")]);
  if (current !== screen) return;
  me = who;
  if (me.role === "user") return view.replaceChildren(el("div", { class: "stack" }, published(data), logosPanel(logos, false)));

  const status = el("div", {});
  const { working } = data;
  const input = el("input", {
    type: "file", accept: "application/pdf", hidden: true,
    onchange: async () => {
      const file = input.files[0];
      if (!file) return;
      if (working?.status === "draft" && !await confirmDialog("Replace the draft?", "Reading a new guideline replaces the current draft.", "Replace draft")) return;
      const body = new FormData();
      body.append("file", file);
      status.replaceChildren(note("info", "Uploading the guideline…"));
      try {
        await api("/rules/guideline", { method: "POST", body });
        route();
      } catch (err) {
        status.replaceChildren(note("error", err.message));
      }
    },
  });
  const reading = working?.status === "reading";

  view.replaceChildren(el("div", { class: "stack" },
    el("section", { class: "panel stack", style: "margin:0" },
      el("h2", { class: "panel-title", style: "margin:0" }, "1. Upload guideline"),
      el("p", { class: "muted" }, "One PDF, up to 50 MB. It is sent to OpenAI to draft the rules and is not kept."),
      reading && note("info", `Reading ${working.sourceName}. This can take a few minutes.`),
      working?.status === "failed" && note("error", working.error),
      me.blocked === "budget" || me.blocked === "no_ai" ? note("warn", BLOCKED[me.blocked]) : null,
      el("div", { class: "actions" }, button("Choose PDF", { onclick: () => input.click(), disabled: reading }, "btn-secondary"), input,
        !working && data.published && button("Edit the current rules", {
          onclick: async () => { try { await api("/rules/draft", { method: "POST" }); route(); } catch (err) { status.replaceChildren(note("error", err.message)); } },
        }, "btn-ghost"),
        !working && !data.published && button("Write rules by hand", {
          onclick: async () => { try { await api("/rules/draft", { method: "POST" }); route(); } catch (err) { status.replaceChildren(note("error", err.message)); } },
        }, "btn-ghost")),
      status),
    logosPanel(logos, true),
    working?.status === "draft" && el("section", { class: "panel stack", style: "margin:0" },
      el("h2", { class: "panel-title", style: "margin:0" }, "2. Review draft and publish"),
      note("warn", data.published ? `This is a draft. Checks still use version ${data.published.number}.` : "This is a draft. Checking stays off until you publish."),
      editor(working.content, status)),
    el("h2", { class: "panel-title", style: "margin:8px 0 0" }, "Published rules"),
    published(data),
    data.versions.length > 1 && el("section", { class: "panel", style: "margin:0" }, el("h2", { class: "panel-title" }, "Earlier versions"),
      data.versions.filter((v) => !v.active).map((v) => el("div", { class: "comment" }, `Version ${v.number} · ${day(v.publishedAt)} · published by ${name(v.publishedBy)}`)))));

  if (reading) setTimeout(() => { if (current === screen) route(); }, 4000);
}

/* ---------- routing ---------- */

async function route() {
  const current = ++screen;
  const [page, id] = location.hash.replace(/^#\/?/, "").split("/");
  const tab = page === "history" || page === "check" ? "history" : page === "rules" ? "rules" : "new";
  for (const link of document.querySelectorAll(".tool-head .tabs a")) {
    if (link.dataset.tab === tab) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
  }
  try {
    if (page === "check" && id) await checkDetail(current, id);
    else if (page === "history") await history(current);
    else if (page === "rules") await rulesScreen(current);
    else await newCheck(current);
  } catch (err) {
    if (current === screen) view.replaceChildren(el("div", { class: "stack" }, note("error", err.message), el("div", {}, button("Try again", { onclick: route }, "btn-secondary"))));
  }
}

async function start() {
  try {
    me = await api("/me");
    document.getElementById("user-email").textContent = me.email;
    document.getElementById("user-initial").textContent = me.email[0].toUpperCase();
    document.getElementById("admin-link").hidden = me.role !== "admin";
  } catch { /* route() shows the error */ }
  window.addEventListener("hashchange", () => { view.replaceChildren(el("p", { class: "muted" }, "Loading…")); route(); });
  route();
}

start();

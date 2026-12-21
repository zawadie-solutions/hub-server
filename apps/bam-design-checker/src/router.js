"use strict";
// The app the hub mounts at /bam-design-checker. The hub has already checked sign-in and access and sets req.hubUser.
const path = require("node:path");
const express = require("express");
const multer = require("multer");
const { HttpError } = require("./errors");
const { roleOf } = require("./roles");
const rules = require("./rules");
const checks = require("./checks");
const logos = require("./logos");

const STATIC_DIR = path.join(__dirname, "..", "static");
const IMAGE_LIMIT = 10 * 1024 * 1024;
const LOGO_LIMIT = 5 * 1024 * 1024;
const PDF_LIMIT = 50 * 1000 * 1000; // OpenAI takes files under 50 MB

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function oneFile(limit, tooBig) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: limit, files: 1, fields: 5, parts: 6 } }).single("file");
  return (req, res, next) => upload(req, res, (err) => {
    if (err) {
      const big = err.code === "LIMIT_FILE_SIZE";
      return next(new HttpError(big ? 413 : 422, big ? tooBig : "That upload could not be read.", "bad_file"));
    }
    if (!req.file) return next(new HttpError(422, "Choose a file first.", "bad_file"));
    req.file.originalname = Buffer.from(req.file.originalname, "latin1").toString("utf8"); // multer reads names as latin1
    next();
  });
}

/** A change must come from a page on this same site. */
function sameOrigin(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  let host = null;
  try { host = new URL(req.get("origin")).host; } catch { /* no or bad Origin */ }
  if (host && host === req.get("host")) return next();
  next(new HttpError(403, "This request did not come from the app.", "origin"));
}

function createRouter({ db, ai }) {
  const router = express.Router();
  const checking = new Set(); // one check at a time per person

  router.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    next();
  });
  router.get("/", (req, res) => { res.set("Cache-Control", "no-cache"); res.sendFile(path.join(STATIC_DIR, "index.html")); });
  router.use("/static", express.static(STATIC_DIR, { index: false }));

  const api = express.Router();
  router.use("/api", api);
  api.use(wrap(async (req, res, next) => {
    if (!req.hubUser) throw new HttpError(401, "Sign in first.", "signed_out");
    const email = req.hubUser.email.toLowerCase();
    req.me = { email, role: await roleOf(db, { email, role: req.hubUser.role }) };
    res.set("Cache-Control", "no-store");
    next();
  }), sameOrigin, express.json({ limit: "200kb" }));

  const manager = (req, res, next) =>
    next(req.me.role === "user" ? new HttpError(403, "Only the guideline manager or an admin can do that.", "forbidden") : undefined);

  api.get("/me", wrap(async (req, res) => {
    const published = await rules.getPublished(db);
    res.json({
      ...req.me,
      rulesVersion: published?.number ?? null,
      formats: published?.content.formats ?? [],
      blocked: !published ? "no_rules" : await ai.blocked(),
    });
  }));

  api.post("/checks", oneFile(IMAGE_LIMIT, "The image is larger than 10 MB."), wrap(async (req, res) => {
    if (checking.has(req.me.email)) throw new HttpError(429, "Your previous check is still running.", "busy");
    checking.add(req.me.email);
    try {
      const id = await checks.runCheck(db, ai, { email: req.me.email, file: req.file, formatId: req.body.format });
      res.status(201).json({ id });
    } finally {
      checking.delete(req.me.email);
    }
  }));
  api.get("/checks", wrap(async (req, res) => {
    res.json({ checks: await checks.listChecks(db, { email: req.query.mine === "1" ? req.me.email : null, verdict: req.query.verdict }) });
  }));
  api.get("/checks/:id", wrap(async (req, res) => {
    const check = await checks.getCheck(db, req.params.id);
    res.json({ ...check, canDelete: req.me.role === "admin" || check.by === req.me.email });
  }));
  api.get("/checks/:id/image", wrap(async (req, res) => {
    const image = await checks.getImage(db, req.params.id);
    res.set({ "Content-Type": image.mime, "Content-Security-Policy": "default-src 'none'; sandbox" }).send(image.data);
  }));
  api.post("/checks/:id/comments", wrap(async (req, res) => {
    await checks.addComment(db, req.params.id, req.me.email, req.body?.text);
    res.status(201).json({});
  }));
  api.delete("/checks/:id", wrap(async (req, res) => {
    await checks.deleteCheck(db, req.params.id, req.me);
    res.json({});
  }));

  api.get("/rules", wrap(async (req, res) => {
    res.json({
      published: await rules.getPublished(db),
      versions: await rules.listVersions(db),
      working: req.me.role === "user" ? null : await rules.getWorking(db),
    });
  }));
  api.post("/rules/guideline", manager, oneFile(PDF_LIMIT, "The PDF is larger than 50 MB."), wrap(async (req, res) => {
    if (req.file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError(422, "Upload the guideline as a PDF.", "bad_file");
    await rules.readGuideline(db, ai, { buffer: req.file.buffer, name: req.file.originalname }, req.me.email);
    res.status(202).json({ working: await rules.getWorking(db) });
  }));
  api.post("/rules/draft", manager, wrap(async (req, res) => res.status(201).json({ working: await rules.startDraft(db, req.me.email) })));
  api.put("/rules/draft", manager, wrap(async (req, res) => res.json({ working: await rules.saveDraft(db, req.body) })));
  api.post("/rules/draft/publish", manager, wrap(async (req, res) => res.json({ published: await rules.publish(db, req.me.email) })));
  api.delete("/rules/draft", manager, wrap(async (req, res) => { await rules.discard(db); res.json({}); }));

  api.get("/logos", wrap(async (req, res) => res.json({ logos: await logos.listLogos(db) })));
  api.get("/logos/:id/image", wrap(async (req, res) => {
    res.set({ "Content-Type": "image/png", "Content-Security-Policy": "default-src 'none'; sandbox" }).send(await logos.getLogoImage(db, req.params.id));
  }));
  api.post("/logos", manager, oneFile(LOGO_LIMIT, "The logo is larger than 5 MB."), wrap(async (req, res) => {
    const id = await logos.addLogo(db, { kind: req.body.kind, label: req.body.label, buffer: req.file.buffer, email: req.me.email });
    res.status(201).json({ id });
  }));
  api.delete("/logos/:id", manager, wrap(async (req, res) => { await logos.removeLogo(db, req.params.id); res.json({}); }));

  api.use((req, res, next) => next(new HttpError(404, "Not found.", "not_found")));
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    const known = err instanceof HttpError;
    const badJson = err.type === "entity.parse.failed";
    if (!known && !badJson) console.error("[bam-design-checker]", err);
    const status = known ? err.status : badJson ? 400 : 500;
    res.status(status).json({ error: known ? err.message : "Something went wrong. Try again.", code: known ? err.code : "error" });
  });
  return router;
}

module.exports = { createRouter };

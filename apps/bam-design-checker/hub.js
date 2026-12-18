"use strict";
// Entry used by the Zawadie hub (server.js): the app it mounts at /bam-design-checker.
const OpenAI = require("openai");
const { loadSettings } = require("./src/settings");
const { createDb } = require("./src/db");
const { createAi } = require("./src/ai");
const { createRouter } = require("./src/router");

async function createSolution() {
  const settings = loadSettings();
  const db = createDb(settings.databaseUrl);
  await db.migrate();
  const client = settings.apiKey ? new OpenAI({ apiKey: settings.apiKey }) : null;
  return createRouter({ db, ai: createAi({ db, client, settings }) });
}

module.exports = { createSolution };

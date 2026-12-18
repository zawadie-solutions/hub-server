"use strict";
// Runs the checker on its own, on this computer only: no hub and no login.
//   node apps/bam-design-checker/dev.js      then open http://127.0.0.1:8110/bam-design-checker/
// DEV_ROLE=employee|admin chooses who you are. DEV_FAKE_AI=1 answers without calling OpenAI.
const path = require("node:path");
// The hub's .env (where you run this from), then this folder's own .env for anything it didn't set.
require("dotenv").config();
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const OpenAI = require("openai");
const { loadSettings } = require("./src/settings");
const { createDb } = require("./src/db");
const { createAi } = require("./src/ai");
const { createRouter } = require("./src/router");

const fakeClient = {
  responses: {
    async create(request) {
      let data;
      if (request.text.format.name === "brand_rules") {
        data = {
          rules: [
            { area: "Logo", text: "The sample logo is visible and unchanged.", required: true },
            { area: "Voice", text: "Copy is friendly and clear.", required: false },
            { area: "Typography", text: "Headings use the sample heading font.", required: true },
          ],
          colors: [{ name: "Sample magenta", hex: "#E51A5A" }, { name: "Sample ink", hex: "#1E293B" }],
          formats: [],
        };
      } else {
        const ids = [...request.input[0].content[0].text.matchAll(/^(R\d+) /gm)].map((m) => m[1]);
        const sample = ["passed", "fail", "cant_tell"];
        data = { results: ids.map((id, i) => ({ id, outcome: sample[i % 3], seen: "Sample answer from the fake AI.", fix: "Sample fix." })) };
      }
      return { output_text: JSON.stringify(data), usage: { input_tokens: 0, output_tokens: 0 } };
    },
  },
};

async function main() {
  const settings = loadSettings();
  const db = createDb(settings.databaseUrl);
  await db.migrate();
  const client = process.env.DEV_FAKE_AI === "1" ? fakeClient : settings.apiKey ? new OpenAI({ apiKey: settings.apiKey }) : null;
  const role = process.env.DEV_ROLE === "employee" ? "employee" : "admin";

  const app = express();
  app.set("strict routing", true);
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
  app.get("/bam-design-checker", (req, res) => res.redirect(301, "/bam-design-checker/"));
  app.use("/bam-design-checker", (req, res, next) => { req.hubUser = { email: `dev.${role}@zawadie.com`, role }; next(); }, createRouter({ db, ai: createAi({ db, client, settings }) }));

  const port = Number(process.env.PORT) || 8110;
  app.listen(port, "127.0.0.1", () => console.log(`BAM Design Checker: http://127.0.0.1:${port}/bam-design-checker/ (as ${role}; Ctrl+C to stop)`));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});

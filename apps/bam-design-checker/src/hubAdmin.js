"use strict";
// What the hub's own admin page needs: who manages the guideline. Uses its own small pool, opened on first use.
const { loadSettings } = require("./settings");
const { createDb } = require("./db");
const roles = require("./roles");

let ready;
function db() {
  if (!ready) {
    ready = (async () => {
      const conn = createDb(loadSettings().databaseUrl);
      await conn.migrate();
      return conn;
    })();
    ready.catch(() => { ready = null; }); // try again next time
  }
  return ready;
}

module.exports = {
  getManager: async () => roles.getManager(await db()),
  setManager: async (email) => roles.setManager(await db(), email),
  clearIfManager: async (email) => roles.clearIfManager(await db(), email),
};

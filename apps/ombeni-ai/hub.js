// Entry used by the Zawadie hub (hub-server/server.js): returns this app for the hub to mount at
// /ombeni-ai. Settings come from the hub's shared environment, optionally OMBENI_-prefixed (see config/env.js), and
// the signed-in user is handed over by the hub as req.hubUser (see services/hubTrust.js).
async function createSolution() {
  process.env.OMBENI_IN_HUB = '1';
  // Knowledge and instructions files back from MySQL first (a redeploy resets them).
  await require('./data/durableFiles').init();
  require('./data/knowledgeStore').reload();
  await require('./data/admins').init();
  await require('./data/workStore').init();
  await require('./data/people').init();
  return require('./server.js');
}

module.exports = { createSolution };

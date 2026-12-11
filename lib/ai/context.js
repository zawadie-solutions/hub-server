// Who is behind the current AI call. The hub sets it for every request to a
// solution (see server.js), so the audit log and kill switch know the
// solution and user even deep inside an app's code. Background jobs have no
// request, so they show as "scheduled".
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

/** Express middleware: runs the rest of the request with this context. */
function withContext(solution) {
  return (req, res, next) => {
    const user = req.hubUser?.email || req.session?.user?.email || null;
    storage.run({ solution, user }, () => next());
  };
}

function current() {
  return storage.getStore() || {};
}

/** Runs fn with a context, for scheduled jobs that should be attributed. */
function run(ctx, fn) {
  return storage.run({ ...current(), ...ctx }, fn);
}

module.exports = { withContext, current, run };

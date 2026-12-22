// The signed-in person's Google connection, for a web request.
//
// With a token key, the only copy is the encrypted one in ombeni_people
// (data/people.js): nothing about Google is written to the session, which the
// hub keeps unencrypted in MySQL. Without a key there's nowhere safe to store
// it, so it stays on the session, as long as that sign-in lasts.
const people = require('../data/people');

let warned = false;
function warnNoKey() {
  if (warned) return;
  warned = true;
  console.warn('⚠️ No token key (OMBENI_TOKEN_KEY or SESSION_SECRET): Google tokens are kept unencrypted in the sign-in session.');
}

/** Keeps what Google just returned from a sign-in. */
async function remember(req, tokens, name) {
  if (!people.canStoreTokens()) {
    warnNoKey();
    req.appSession.googleTokens = tokens;
    return;
  }
  delete req.appSession.googleTokens;
  await people.saveGoogle(req.appSession.user.email, tokens, name);
}

// Sessions from before this change still hold tokens. They're removed, and first
// moved to ombeni_people if that has no usable copy, so nobody has to connect
// again. A disconnected (google: null) or broken connection stays that way.
async function moveOffSession(req, email) {
  const old = req.appSession.googleTokens;
  const person = await people.get(email);
  const google = person ? person.google : undefined;
  const unreadable = Boolean(google && !google.broken && !people.googleTokens(person));
  if (old.refresh_token && (google === undefined || unreadable)) await people.saveGoogle(email, old);
  delete req.appSession.googleTokens; // only once saved: a failed save keeps them
}

/** { refresh_token, scope } for this request's person, or null. */
async function googleTokensFor(req) {
  if (!people.canStoreTokens()) {
    warnNoKey();
    return req.appSession.googleTokens || null;
  }
  const email = req.appSession.user && req.appSession.user.email;
  if (!email) return null;
  if (req.appSession.googleTokens) await moveOffSession(req, email);
  return people.googleTokens(await people.get(email));
}

module.exports = { remember, googleTokensFor };

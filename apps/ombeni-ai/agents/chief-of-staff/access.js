// Who may use Chief-of-Staff. Deliberately separate from both "hub admin" and
// "Ombeni admin": neither gives access by itself.
//
//   owner   - listed in OMBENI_CHIEF_OF_STAFF_OWNERS (server settings only, so
//             nobody can make themselves one from inside an app). Can grant access.
//   manager - granted by an owner. Views everything and edits objectives, KPI
//             definitions, targets, results and initiatives.
//   viewer  - granted by an owner. Views, asks and generates reports.
//
// Unless OMBENI_CHIEF_OF_STAFF_REQUIRE_ADMIN=false, the person must also be a
// hub admin or an Ombeni admin. Turning that off is how a leader who isn't an
// admin is added later.
const LEVELS = { viewer: 1, manager: 2, owner: 3 };

function createAccessPolicy({ repo, owners = [], requireAdmin = true, isOmbeniAdmin }) {
  const ownerSet = new Set(owners.map(e => String(e).trim().toLowerCase()).filter(Boolean));

  /** The person's role, or null. `hubUser` is the hub's own signed-in user. */
  async function roleFor(hubUser) {
    const email = String(hubUser?.email || '').trim().toLowerCase();
    if (!email) return null;
    if (requireAdmin && hubUser.role !== 'admin' && !(await isOmbeniAdmin(email))) return null;
    if (ownerSet.has(email)) return 'owner';
    const grant = await repo.getAccess(email);
    return grant && (grant.role === 'viewer' || grant.role === 'manager') ? grant.role : null;
  }

  const atLeast = (role, level) => Boolean(role) && LEVELS[role] >= LEVELS[level];

  return { roleFor, atLeast, isOwnerEmail: (email) => ownerSet.has(String(email).toLowerCase()), owners: [...ownerSet] };
}

module.exports = { createAccessPolicy };

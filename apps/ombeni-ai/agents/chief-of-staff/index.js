// Wires Chief-of-Staff to the hub's database, the guarded AI client and the
// audit log. Settings (hub environment, see docs/chief-of-staff.md):
//   OMBENI_CHIEF_OF_STAFF=on              switch it on (default off)
//   OMBENI_CHIEF_OF_STAFF_OWNERS=a@..,b@.. who can use it and grant access
//   OMBENI_CHIEF_OF_STAFF_REQUIRE_ADMIN    "false" admits granted non-admins
//   OMBENI_CHIEF_OF_STAFF_TIMEZONE         which day "today" is (default UTC)
//   OMBENI_CHIEF_OF_STAFF_STALE_DAYS       when a month-to-date figure is stale (7)
//   OMBENI_CHIEF_OF_STAFF_MODEL            default gpt-4o
const env = require('../../config/env');
const audit = require('../../../../lib/ai/audit');
const admins = require('../../data/admins');
const { createRepository } = require('./repository');
const { createAccessPolicy } = require('./access');
const { createPerformanceService } = require('./services/performanceService');
const { createStrategicGoalService } = require('./services/strategicGoalService');
const { createReportService } = require('./services/executiveReportService');
const { createAgent, INSTRUCTIONS } = require('./agent');
const { createRouter } = require('./router');

function chiefOfStaffRouter(config = env.chiefOfStaff) {
  // Only inside the hub: it needs the hub's sign-in and MySQL.
  if (!env.IN_HUB || !config.enabled) return createRouter({ enabled: false });

  const repo = createRepository(require('../../../../store/db').query);
  const access = createAccessPolicy({ repo, owners: config.owners, requireAdmin: config.requireAdmin, isOmbeniAdmin: admins.isAdmin });
  const performance = createPerformanceService({ repo, timeZone: config.timeZone, staleAfterDays: config.staleAfterDays });
  const goals = createStrategicGoalService({ repo, performance });

  let guarded = null;
  const client = env.isOpenAIConfigured
    ? () => (guarded = guarded || require('../../services/aiClient').createGuardedClient(() => INSTRUCTIONS))
    : null;
  const reports = createReportService({ repo, performance, client, model: config.model });
  const agent = client ? createAgent({ performance, client, audit, model: config.model }) : null;

  if (!config.owners.length) console.warn('[chief-of-staff] switched on, but OMBENI_CHIEF_OF_STAFF_OWNERS is empty: nobody can use it.');
  return createRouter({ enabled: true, repo, access, performance, goals, reports, agent, audit, aiAvailable: Boolean(client) });
}

module.exports = { chiefOfStaffRouter };

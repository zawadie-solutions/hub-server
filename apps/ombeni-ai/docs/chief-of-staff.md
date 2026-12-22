# Chief-of-Staff agent

An admin-only executive intelligence agent inside Ombeni AI, at `/ombeni-ai/chief-of-staff/`.
Off by default.

## 1. Ombeni as it was

- The hub (`server.js`) signs people in (MySQL-backed sessions) and mounts Ombeni in its own process
  at `/ombeni-ai`, handing over `req.hubUser`.
- Express 4 with routes in `routes/`, services in `services/`, data access in `data/`. Tables are
  created at boot; most rows are JSON in a `data` column.
- Every model call goes through `services/aiClient.js` → `lib/ai/guardedClient.js` (kill switch,
  injection detection, output inspection, audit log). Tool loop in `services/openaiService.js`.
- Two separate admin ideas: hub role `admin`, and the `ombeni_admins` table.

Reused: hub sign-in, `store/db.js`, the guarded AI client, `lib/ai` (audit, untrusted-data wrapping,
rate limit), `chatGuard.sanitizeChatMessages`, Ombeni's stylesheet.

## 2. Architecture

```
agents/chief-of-staff/
  index.js        wiring and settings      router.js   all routes, one permission gate
  access.js       who may do what          agent.js    own instructions, read-only tools
  repository.js   all SQL                  migrate.js  run by hand
  migrations/     up and down SQL          ui/         page, served only behind the gate
  services/       periods, KPI maths, performance snapshot, initiatives, data quality,
                  strategic goals (writes), executive reports
```

Ombeni's prompt and tools are not shared with this agent, and Chief-of-Staff data is not given to Ask
Ombeni. Changes to existing files: the mount in `server.js`, settings in `config/env.js`, a client
factory in `aiClient.js`, a hidden navigation link in `public/`.

## 3. Database

All tables are new and prefixed `cos_`. Nothing existing is altered.

| Table | Holds |
|---|---|
| `cos_access` | viewer / manager grants |
| `cos_business_functions`, `cos_objectives` | functions and strategic objectives |
| `cos_kpis`, `cos_kpi_targets` | KPI definitions; targets by effective date |
| `cos_kpi_results` | append-only measurements with source, quality, who and when (the history) |
| `cos_initiatives`, `cos_initiative_kpis` | initiatives and the KPIs they should move |
| `cos_data_sources` | connection status and freshness |
| `cos_reports` | generated reports with the result ids they used |
| `cos_schema_migrations` | what has been applied |

`001` creates the tables. `002` seeds **sample** targets ($10,000 monthly revenue, 1–3 new customers a
month), retention with no target, and upstream activity KPIs with no targets. The real targets are not
in this public repository: a manager enters them on the KPI page after setup.

```
npm run cos:migrate -- status
npm run cos:migrate -- up --confirm <database name>
npm run cos:migrate -- down --confirm <database name>   # deletes all Chief-of-Staff data
```

## 4. Endpoints

All under `/ombeni-ai/chief-of-staff`. Every one except `/access` returns 403 without access, and
404 when the agent is off. Changes must be same-origin JSON.

| Method and path | Needs |
|---|---|
| `GET /access` | hub sign-in (answers yes or no only) |
| `GET /`, `/app.js`, `/app.css` | viewer |
| `GET /api/me`, `/api/snapshot?month=`, `/api/kpis`, `/api/kpis/:code/history?months=`, `/api/sources` | viewer |
| `GET /api/reports`, `/api/reports/:id`; `POST /api/reports` `{type, month?}` | viewer |
| `POST /api/ask` `{messages}` | viewer |
| `PUT /api/kpis/:code`; `POST /api/kpis/:code/targets`, `/results` | manager |
| `POST /api/objectives`, `/api/initiatives`; `PUT .../:id` | manager |
| `GET`, `PUT /api/access-list`; `DELETE /api/access-list/:email` | owner |

## 5. Agent instructions and tools

Instructions: `agent.js` (`INSTRUCTIONS`); report commentary: `executiveReportService.js`.
Tools, all read-only: `get_performance_snapshot`, `get_kpi_history`, `list_initiatives`,
`list_objectives`. Access is checked again before each tool reads. Results are wrapped as untrusted
data. All arithmetic is done in `services/kpiService.js`, never by the model.

## 6. Integrations

| System | State |
|---|---|
| OpenAI | used, through the guarded client. **Performance figures, initiative notes and questions are sent to OpenAI.** |
| Manual entry | the only source of results in this release |
| Monday.com | not connected to Chief-of-Staff yet: which boards hold initiatives is undecided |
| GoHighLevel | not built: needs account access and a look at its real pipelines and fields |

## 7. Security and permissions

Access = (hub admin **or** Ombeni admin) **and** (listed as owner **or** granted in `cos_access`).
Being an admin alone gives nothing. Owners are set only in server settings. To add a leader who is not
an admin, set `OMBENI_CHIEF_OF_STAFF_REQUIRE_ADMIN=false` and grant them; they also need Ombeni AI
access in the hub.

Audited in `ai_audit_log` (solution `ombeni-ai`, events `cos-*`): page and data access, denials,
questions, tool reads, reports, every change and permission change. No figures or message text.
The Ombeni kill switch suspends Chief-of-Staff too.

Known security gaps are tracked outside this public repository.

## 8. Testing

```
cd apps/ombeni-ai && npm test                 # Ombeni and Chief-of-Staff
TEST_DATABASE_URL=mysql://user:pass@host:3306 npm test   # also the migrations, in a throwaway database
npx vitest run --dir tests                    # from the repo root: hub and guardrails
```

Run Ombeni's tests from `apps/ombeni-ai`. From the repo root they load the root `.env`, write test
events into that database's audit log, and may not exit.

`.github/workflows/ci.yml` runs these on MySQL 8 and MariaDB 11. It does not block a deployment by
itself: that needs branch protection on `main`. Other apps' tests are not in it.

Not covered: the model's actual answers (tests use a scripted one), the pages against the real hub,
and Slack, Monday and Google against the real services.

## 9. Deployment and rollback

Settings (hub environment):

| Name | Default |
|---|---|
| `OMBENI_CHIEF_OF_STAFF` | off; `on` to enable |
| `OMBENI_CHIEF_OF_STAFF_OWNERS` | empty (nobody) |
| `OMBENI_CHIEF_OF_STAFF_REQUIRE_ADMIN` | `true` |
| `OMBENI_CHIEF_OF_STAFF_TIMEZONE` | `UTC` |
| `OMBENI_CHIEF_OF_STAFF_STALE_DAYS` | `7` |
| `OMBENI_CHIEF_OF_STAFF_MODEL` | `gpt-4o` |

Checklist:

1. CI passes on the pull request.
2. Confirm which database production uses; take a backup and check it restores.
3. Deploy with the flag off. Check Ombeni works as before.
4. Run `status`, then `up`, against that database.
5. Set owners, time zone and the flag; restart.
6. As an owner, open the dashboard and replace the sample targets with the real ones. As an employee, confirm the address returns 403.
7. Update the Ombeni AI record on the AI governance page (new data: executive performance figures).

Rollback: set the flag off and restart. Ombeni is unaffected and the data stays. Run `down` only to
delete the data too.

## 10. Progress and open decisions

Built: access control, schema, KPI calculations, dashboard, goals, KPIs and history, initiatives,
sales and retention views, on-demand reports, the agent, administration.

Not built: GoHighLevel and Monday feeds, scheduled daily or pre-meeting reports, any delivery outside
the page.

Decisions needed from leadership:

- Who owns the agent, and who else gets access.
- How revenue is counted (booked, invoiced or collected) and from which system.
- When someone counts as a new customer.
- How retention is calculated, and its target.
- Definitions and targets for the upstream activities.
- Reporting time zone, leadership meeting day and time, and who receives reports.
- Whether executive figures may be sent to OpenAI under the current agreement.
- The real targets and the date they took effect (the seeded ones are samples).

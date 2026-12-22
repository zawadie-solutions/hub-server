// The migrations and every SQL statement, against a real MySQL or MariaDB.
// Needs TEST_DATABASE_URL (a server URL with rights to create databases); CI
// provides one. It works in its own throwaway database and drops it afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const migrate = require('../agents/chief-of-staff/migrate');
const { createRepository } = require('../agents/chief-of-staff/repository');
const { createPerformanceService } = require('../agents/chief-of-staff/services/performanceService');
const { createStrategicGoalService } = require('../agents/chief-of-staff/services/strategicGoalService');

test('each migration file splits into statements', () => {
  for (const v of migrate.versions()) {
    assert.ok(migrate.statements(`${v}.up.sql`).length > 0);
    assert.ok(migrate.statements(`${v}.down.sql`).length > 0);
  }
});

const server = process.env.TEST_DATABASE_URL;

test('migrations apply, work, reverse and apply again without touching other tables', { skip: !server && 'TEST_DATABASE_URL is not set' }, async (t) => {
  const mysql = require('mysql2/promise');
  const name = `cos_test_${process.pid}_${Date.now()}`;
  const admin = await mysql.createConnection({ uri: server });
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const conn = await mysql.createConnection({ uri: url.toString() });
  t.after(async () => {
    await conn.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });

  await conn.query('CREATE TABLE ombeni_admins (email VARCHAR(191) PRIMARY KEY)');
  await conn.query("INSERT INTO ombeni_admins VALUES ('kept@zawadie.com')");

  const repo = createRepository(async (sql, params = []) => (await conn.execute(sql, params))[0]);
  assert.equal(await repo.isReady(), false);
  assert.deepEqual(await migrate.up(conn), migrate.versions());
  assert.deepEqual(await migrate.up(conn), [], 'running it again does nothing');
  assert.equal(await repo.isReady(), true);

  const performance = createPerformanceService({ repo });
  const goals = createStrategicGoalService({ repo, performance });
  const month = performance.currentMonth();
  await goals.recordResult('monthly_revenue', { month, actual: 100.5, source: 'test', quality: 'confirmed' }, 'a@zawadie.com');
  await goals.setTarget('monthly_revenue', { from_month: month, target_min: 201 }, 'a@zawadie.com');
  await goals.setTarget('monthly_revenue', { from_month: month, target_min: 402 }, 'a@zawadie.com');
  const objectiveId = await goals.saveObjective(null, { name: 'Test objective' });
  await goals.saveObjective(objectiveId, { name: 'Test objective', status: 'paused' });
  await goals.updateKpiDefinition('monthly_revenue', { calculation: 'test' });
  const kpiId = (await repo.listKpis())[0].id;
  const initiativeId = await goals.saveInitiative(null, { name: 'Test', kpi_ids: [kpiId], function_id: (await repo.listFunctions())[0].id });
  await goals.saveInitiative(initiativeId, { name: 'Test', kpi_ids: [kpiId], end_date: '2026-01-31' });

  const snapshot = await performance.snapshot();
  const revenue = snapshot.metrics.find(m => m.code === 'monthly_revenue');
  assert.equal(revenue.actual, 100.5);
  assert.equal(revenue.target.min, 402);
  assert.equal(revenue.achievementPercent, 25);
  assert.deepEqual(snapshot.initiatives[0].kpi_ids, [kpiId]);
  assert.equal(snapshot.initiatives[0].end_date, '2026-01-31');

  const reportId = await repo.insertReport({ type: 'daily', period_start: `${month}-01`, period_end: `${month}-01`, status: 'complete', content: { a: 1 }, generated_by: 'a@zawadie.com' });
  assert.deepEqual((await repo.getReport(reportId)).content, { a: 1 });
  assert.equal((await repo.listReports()).length, 1);
  await repo.upsertAccess({ email: 'v@zawadie.com', role: 'viewer', granted_by: 'a@zawadie.com' });
  assert.equal((await repo.getAccess('V@zawadie.com')).role, 'viewer');
  assert.equal((await repo.listAccess()).length, 1);
  await repo.deleteAccess('v@zawadie.com');
  assert.equal(await repo.getAccess('v@zawadie.com'), null);
  assert.equal((await repo.listDataSources()).length, 3);

  assert.deepEqual(await migrate.down(conn), [...migrate.versions()].reverse());
  assert.equal(await repo.isReady(), false);
  const [kept] = await conn.query('SELECT email FROM ombeni_admins');
  assert.equal(kept.length, 1);
  assert.deepEqual(await migrate.up(conn), migrate.versions());
});

-- Removes the seeded rows that nothing has come to depend on. A seeded KPI,
-- objective or function with results or initiatives against it is kept: 001's
-- down script removes everything.
DELETE FROM cos_kpi_targets WHERE set_by = 'seed';
DELETE FROM cos_kpis WHERE code IN ('monthly_revenue','new_customers','customer_retention','leads_generated','leads_qualified','prospects_contacted','sales_calls','follow_ups','appointments_booked','opportunities_created','opportunities_won')
  AND id NOT IN (SELECT kpi_id FROM cos_kpi_results)
  AND id NOT IN (SELECT kpi_id FROM cos_kpi_targets)
  AND id NOT IN (SELECT kpi_id FROM cos_initiative_kpis);
DELETE FROM cos_objectives WHERE name IN ('Monthly revenue','Customer acquisition','Customer retention')
  AND id NOT IN (SELECT objective_id FROM cos_kpis WHERE objective_id IS NOT NULL)
  AND id NOT IN (SELECT objective_id FROM cos_initiatives WHERE objective_id IS NOT NULL);
DELETE FROM cos_business_functions WHERE code IN ('sales','marketing','retention')
  AND id NOT IN (SELECT function_id FROM cos_kpis WHERE function_id IS NOT NULL)
  AND id NOT IN (SELECT function_id FROM cos_initiatives WHERE function_id IS NOT NULL);
DELETE FROM cos_data_sources WHERE code IN ('manual','monday','gohighlevel');

-- SAMPLE targets, not the company's own (this repository is public). A manager
-- enters the real ones on the KPI page after setup. No actual results, and no
-- calculation definitions that haven't been decided.
INSERT IGNORE INTO cos_business_functions (code, name) VALUES
  ('sales', 'Sales'), ('marketing', 'Marketing'), ('retention', 'Customer Retention');

INSERT IGNORE INTO cos_objectives (name, description, target_text) VALUES
  ('Monthly revenue', 'Reach the monthly revenue target.', 'Sample: $10,000 a month'),
  ('Customer acquisition', 'Win new customers every month.', 'Sample: 1-3 new customers a month'),
  ('Customer retention', 'Monitor and improve customer retention.', 'No numeric target set yet');

INSERT IGNORE INTO cos_kpis (code, name, unit, objective_id, function_id)
SELECT k.code, k.name, k.unit, o.id, f.id FROM (
  SELECT 'monthly_revenue' code, 'Monthly revenue' name, 'USD' unit, 'Monthly revenue' objective, 'sales' func
  UNION ALL SELECT 'new_customers', 'New customers', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'customer_retention', 'Customer retention rate', 'percent', 'Customer retention', 'retention'
  UNION ALL SELECT 'leads_generated', 'Leads generated', 'count', 'Customer acquisition', 'marketing'
  UNION ALL SELECT 'leads_qualified', 'Leads qualified', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'prospects_contacted', 'Prospects contacted', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'sales_calls', 'Sales calls', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'follow_ups', 'Follow-ups', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'appointments_booked', 'Appointments booked', 'count', 'Customer acquisition', 'sales'
  UNION ALL SELECT 'opportunities_created', 'Opportunities created', 'count', 'Monthly revenue', 'sales'
  UNION ALL SELECT 'opportunities_won', 'Opportunities won', 'count', 'Monthly revenue', 'sales'
) k
JOIN cos_objectives o ON o.name = k.objective
JOIN cos_business_functions f ON f.code = k.func;

INSERT IGNORE INTO cos_kpi_targets (kpi_id, period_start, target_min, target_max, set_by)
SELECT id, '2026-01-01', 10000, NULL, 'seed' FROM cos_kpis WHERE code = 'monthly_revenue';
INSERT IGNORE INTO cos_kpi_targets (kpi_id, period_start, target_min, target_max, set_by)
SELECT id, '2026-01-01', 1, 3, 'seed' FROM cos_kpis WHERE code = 'new_customers';

INSERT IGNORE INTO cos_data_sources (code, name, status) VALUES
  ('manual', 'Entered by an authorised leader', 'manual'),
  ('monday', 'Monday.com', 'not_connected'),
  ('gohighlevel', 'GoHighLevel', 'not_connected');

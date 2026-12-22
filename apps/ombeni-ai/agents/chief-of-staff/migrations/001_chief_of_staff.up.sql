-- Chief-of-Staff tables. Additive only: nothing here touches an existing table.
CREATE TABLE IF NOT EXISTS cos_access (
  email VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL PRIMARY KEY,
  role VARCHAR(16) NOT NULL,
  granted_by VARCHAR(191) NOT NULL,
  granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cos_business_functions (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  responsibilities TEXT NULL,
  UNIQUE KEY cos_functions_code (code)
);

CREATE TABLE IF NOT EXISTS cos_objectives (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  target_text VARCHAR(255) NULL,
  owner_email VARCHAR(191) NULL,
  start_date DATE NULL,
  end_date DATE NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY cos_objectives_name (name)
);

CREATE TABLE IF NOT EXISTS cos_kpis (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  unit VARCHAR(16) NOT NULL,
  direction VARCHAR(16) NOT NULL DEFAULT 'higher',
  calculation TEXT NULL,
  frequency VARCHAR(16) NOT NULL DEFAULT 'monthly',
  objective_id INT NULL,
  function_id INT NULL,
  data_source VARCHAR(64) NOT NULL DEFAULT 'manual',
  active TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY cos_kpis_code (code),
  CONSTRAINT cos_kpis_objective FOREIGN KEY (objective_id) REFERENCES cos_objectives (id),
  CONSTRAINT cos_kpis_function FOREIGN KEY (function_id) REFERENCES cos_business_functions (id)
);

-- A target applies from period_start until period_end (NULL = until replaced).
CREATE TABLE IF NOT EXISTS cos_kpi_targets (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kpi_id INT NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NULL,
  target_min DECIMAL(18,2) NOT NULL,
  target_max DECIMAL(18,2) NULL,
  set_by VARCHAR(191) NOT NULL,
  set_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY cos_targets_period (kpi_id, period_start),
  CONSTRAINT cos_targets_kpi FOREIGN KEY (kpi_id) REFERENCES cos_kpis (id)
);

-- Append-only: a correction is a new row, so history is never overwritten.
CREATE TABLE IF NOT EXISTS cos_kpi_results (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kpi_id INT NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  actual DECIMAL(18,2) NOT NULL,
  source VARCHAR(191) NOT NULL,
  quality VARCHAR(16) NOT NULL,
  note TEXT NULL,
  measured_at DATETIME NOT NULL,
  entered_by VARCHAR(191) NOT NULL,
  KEY cos_results_period (kpi_id, period_start, measured_at),
  CONSTRAINT cos_results_kpi FOREIGN KEY (kpi_id) REFERENCES cos_kpis (id)
);

CREATE TABLE IF NOT EXISTS cos_initiatives (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(191) NOT NULL,
  description TEXT NULL,
  function_id INT NULL,
  objective_id INT NULL,
  owner_email VARCHAR(191) NULL,
  start_date DATE NULL,
  end_date DATE NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'planned',
  progress_percent TINYINT UNSIGNED NULL,
  progress_note TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT cos_initiatives_function FOREIGN KEY (function_id) REFERENCES cos_business_functions (id),
  CONSTRAINT cos_initiatives_objective FOREIGN KEY (objective_id) REFERENCES cos_objectives (id)
);

CREATE TABLE IF NOT EXISTS cos_initiative_kpis (
  initiative_id INT NOT NULL,
  kpi_id INT NOT NULL,
  PRIMARY KEY (initiative_id, kpi_id),
  CONSTRAINT cos_ik_initiative FOREIGN KEY (initiative_id) REFERENCES cos_initiatives (id) ON DELETE CASCADE,
  CONSTRAINT cos_ik_kpi FOREIGN KEY (kpi_id) REFERENCES cos_kpis (id)
);

CREATE TABLE IF NOT EXISTS cos_data_sources (
  code VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  status VARCHAR(24) NOT NULL,
  last_success_at DATETIME NULL,
  last_failure_at DATETIME NULL,
  last_error VARCHAR(500) NULL
);

CREATE TABLE IF NOT EXISTS cos_reports (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  type VARCHAR(16) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status VARCHAR(16) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  generated_by VARCHAR(191) NOT NULL,
  generated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY cos_reports_at (generated_at)
);

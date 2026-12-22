-- Group finder and outreach tracking. The app creates this itself on start (database/schema.sql);
-- run it by hand only if the database user cannot CREATE TABLE.

-- Adult groups near a store that could book an event, and where outreach to each stands.
-- status: not_contacted | contacted | replied | booked | not_a_fit
CREATE TABLE IF NOT EXISTS outreach_groups (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  location_id VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  name_key VARCHAR(180) NOT NULL,       -- normalized name, so a new search does not add the same group twice
  category VARCHAR(20) NOT NULL DEFAULT 'other',
  why TEXT NOT NULL,
  approach TEXT NOT NULL,
  draft_subject VARCHAR(160) NULL,
  draft_message TEXT NULL,
  sources JSON NULL,
  status VARCHAR(14) NOT NULL DEFAULT 'not_contacted',
  notes VARCHAR(1000) NULL,
  is_new TINYINT(1) NOT NULL DEFAULT 0,       -- first found by the latest search
  seen_latest TINYINT(1) NOT NULL DEFAULT 1,  -- found again by the latest search
  check_by_hand TINYINT(1) NOT NULL DEFAULT 0, -- official source page refused the app, so only a person has seen it
  reviewed_at TIMESTAMP NULL DEFAULT NULL,
  reviewed_by VARCHAR(190) NULL,
  contacted_at TIMESTAMP NULL DEFAULT NULL,
  updated_at TIMESTAMP NULL DEFAULT NULL,
  updated_by VARCHAR(190) NULL,
  last_seen_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_group (location_id, name_key),
  CONSTRAINT fk_groups_store FOREIGN KEY (location_id) REFERENCES stores(location_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

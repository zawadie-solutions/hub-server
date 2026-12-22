// The groups a person has reviewed, as reference text for the planner's answers, plans and drafts.
import pool from '../config/db.js';

export async function reviewedGroups(locationId) {
  const [rows] = await pool.execute(
    `SELECT name, category, why, approach, status FROM outreach_groups
      WHERE location_id = ? AND reviewed_at IS NOT NULL AND status <> 'not_a_fit' ORDER BY updated_at DESC, id LIMIT 12`,
    [locationId]
  );
  return rows.map((g) => ({
    content: `${g.name} (${g.category.replace(/_/g, ' ')}). Why: ${g.why} Approach: ${g.approach} Outreach status: ${g.status.replace(/_/g, ' ')}.`
  }));
}

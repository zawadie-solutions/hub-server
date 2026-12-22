// Reports are assembled from the validated snapshot, so they exist (and are
// right) with or without the model. The model may add a commentary, kept in its
// own field and labelled as AI interpretation. Nothing is sent anywhere.
const { wrapUntrusted } = require('../../../../../lib/ai/guardrails');

const TYPES = { daily: 'Daily leadership update', weekly: 'Weekly summary', monthly: 'Monthly summary', briefing: 'Meeting briefing' };

const UPSTREAM = ['leads_generated', 'leads_qualified', 'prospects_contacted', 'sales_calls', 'follow_ups', 'appointments_booked'];
const PIPELINE = ['opportunities_created', 'opportunities_won'];

function sections(snapshot) {
  const pick = (codes) => snapshot.metrics.filter(m => codes.includes(m.code));
  const counts = {};
  for (const m of snapshot.metrics) counts[m.status] = (counts[m.status] || 0) + 1;
  return {
    overall: counts,
    revenue: pick(['monthly_revenue']),
    acquisition: pick(['new_customers']),
    retention: pick(['customer_retention']),
    pipeline: pick(PIPELINE),
    upstream: pick(UPSTREAM),
    initiatives: snapshot.initiatives.filter(i => !['completed', 'cancelled'].includes(i.status)),
    risks: snapshot.attention,
    positives: snapshot.positives,
    dataQuality: snapshot.dataQuality
  };
}

const COMMENTARY_RULES = `You write the commentary on an executive report for Zawadie Solutions leadership.
Use only the figures in the data. Do not calculate new ones. Say where data is missing, estimated or unverified.
Do not claim a cause: say "may" and name what would confirm it.
Write two short plain-text parts, no Markdown: "Interpretation:" (what stands out) and "Recommended attention:" (at most three points). Under 200 words.`;

function createReportService({ repo, performance, client = null, model = 'gpt-4o' }) {
  async function commentary(content) {
    if (!client) return { text: null, unavailable: 'AI commentary is not set up.' };
    try {
      const response = await client().chat.completions.create({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: COMMENTARY_RULES },
          { role: 'user', content: wrapUntrusted('validated report data', JSON.stringify(content), { max: 60000 }) }
        ]
      });
      return { text: String(response.choices[0].message.content || '').slice(0, 4000) || null };
    } catch (err) {
      console.error('⚠️ Chief-of-Staff commentary failed:', err.message);
      return { text: null, unavailable: 'AI commentary could not be written this time. The figures are complete.' };
    }
  }

  async function generate({ type, month, by }) {
    if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw Object.assign(new Error('Choose daily, weekly, monthly or briefing.'), { status: 400 });
    const snapshot = await performance.snapshot(month || undefined);
    const content = {
      title: TYPES[type],
      asOf: snapshot.asOf,
      month: snapshot.month,
      percentElapsed: snapshot.period.percentElapsed,
      // KPIs are monthly, so a daily or weekly report is the month so far.
      basis: snapshot.period.percentElapsed < 100 ? 'Month to date' : 'Whole month',
      ...sections(snapshot),
      sourceResultIds: snapshot.metrics.flatMap(m => [m.resultId, m.previous?.resultId]).filter(Boolean)
    };
    content.aiCommentary = await commentary(content);
    const id = await repo.insertReport({ type, period_start: snapshot.period.start, period_end: snapshot.period.end, status: content.aiCommentary.text ? 'complete' : 'figures_only', content, generated_by: by });
    return { id, type, content };
  }

  return { generate, list: () => repo.listReports(), get: (id) => repo.getReport(Number(id) || 0) };
}

module.exports = { createReportService, TYPES, COMMENTARY_RULES };

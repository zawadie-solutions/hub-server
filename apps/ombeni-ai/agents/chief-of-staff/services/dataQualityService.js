// What is missing, stale or unconfirmed, so it is said rather than papered over.
function dataQuality(metrics, sources) {
  const names = (list) => list.map(m => m.name);
  return {
    kpis: metrics.length,
    withResults: metrics.filter(m => m.actual !== null).length,
    missing: names(metrics.filter(m => m.actual === null)),
    stale: names(metrics.filter(m => m.stale)),
    unconfirmed: names(metrics.filter(m => m.quality === 'estimate' || m.quality === 'unverified')),
    withoutDefinition: names(metrics.filter(m => !m.definition)),
    sources: sources.map(s => ({ name: s.name, status: s.status, lastSuccessAt: s.last_success_at, lastFailureAt: s.last_failure_at, lastError: s.last_error }))
  };
}

module.exports = { dataQuality };

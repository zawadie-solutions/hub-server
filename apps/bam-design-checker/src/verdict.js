"use strict";
const OUTCOMES = ["passed", "warning", "fail", "cant_tell", "not_applicable"];

/** The verdict is worked out here, never by the AI. */
function verdictOf(results) {
  if (results.some((r) => r.outcome === "fail" && r.required)) return "non_aligned";
  if (results.some((r) => ["fail", "warning", "cant_tell"].includes(r.outcome))) return "partial";
  return "aligned";
}

module.exports = { OUTCOMES, verdictOf };

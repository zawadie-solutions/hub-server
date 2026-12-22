"use strict";
const OUTCOMES = ["passed", "warning", "fail", "cant_tell", "not_applicable"];

/** The verdict is worked out here, never by the AI. */
function verdictOf(results) {
  if (results.some((r) => r.outcome === "fail" && r.required)) return "non_aligned";
  // "Cannot tell" (an exact font, say) is listed for a person to check by eye and does not lower the verdict,
  // unless the AI gave no answer at all for that rule.
  if (results.some((r) => r.outcome === "fail" || r.outcome === "warning" || r.unanswered)) return "partial";
  return "aligned";
}

module.exports = { OUTCOMES, verdictOf };

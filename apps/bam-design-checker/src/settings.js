"use strict";
// Settings from the environment. BAM_DESIGN_* wins over the hub's shared names.
function loadSettings(env = process.env) {
  const number = (value, fallback) =>
    value !== undefined && value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
  return {
    databaseUrl: env.BAM_DESIGN_DATABASE_URL || env.HUB_DATABASE_URL || env.DATABASE_URL || "",
    apiKey: env.BAM_DESIGN_OPENAI_API_KEY || env.OPENAI_API_KEY || "",
    model: env.BAM_DESIGN_OPENAI_MODEL || "gpt-6-luna",
    // Standard gpt-6-luna prices (USD per million tokens), checked 18 December 2026. Change them with the model.
    priceIn: number(env.BAM_DESIGN_PRICE_INPUT_PER_MTOK, 0.1),
    priceOut: number(env.BAM_DESIGN_PRICE_OUTPUT_PER_MTOK, 0.5),
    budgetUsd: number(env.BAM_DESIGN_MONTHLY_BUDGET_USD, 20),
  };
}
module.exports = { loadSettings };

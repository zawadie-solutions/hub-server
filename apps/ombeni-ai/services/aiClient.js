const OpenAI = require('openai');
const env = require('../config/env');
const { guardClient } = require('../../../lib/ai/guardedClient');

// The one OpenAI client every Ombeni feature uses, wrapped by the hub's
// guardrails (lib/ai): the kill switch, prompt-injection checks, output
// inspection for secrets and prompt leaks, and the AI audit log all apply to
// every call (Zawadie AI Governance Framework, section 8). Every call also
// carries the security rules for untrusted content as its first system message.
let client = null;

// What a reply must never repeat: Ombeni's own identity rules and the
// leadership instructions. (The knowledge base is meant to be quoted.)
function protectedPrompt() {
  const { OMBENI_IDENTITY } = require('./openaiService');
  const custom = require('../data/systemInstructions').get().body || '';
  return `${OMBENI_IDENTITY || ''}\n${custom}`;
}

function openai() {
  if (!client) client = guardClient(new OpenAI({ apiKey: env.OPENAI_API_KEY }), 'ombeni-ai', { policy: true, protect: protectedPrompt });
  return client;
}

// A separately guarded client for another agent in this app: the same kill
// switch, checks and audit log, protecting that agent's own instructions.
function createGuardedClient(protect) {
  return guardClient(new OpenAI({ apiKey: env.OPENAI_API_KEY }), 'ombeni-ai', { policy: true, protect });
}

module.exports = { openai, createGuardedClient };

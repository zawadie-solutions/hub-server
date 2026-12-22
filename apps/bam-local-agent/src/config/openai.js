import fs from 'node:fs';
import dotenv from 'dotenv';
import OpenAI from 'openai';
import { guardClient } from '../../../../lib/ai/guardedClient.js';

export const EMBEDDING_MODEL = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
export const CHAT_MODEL = process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini';
export const OPENAI_TIMEOUT_MS = 60_000;

// This app uses the Zawadie hub's OpenAI key: the hub's environment when it runs inside the hub, and the hub's .env file
// when it is started on its own from this repository. BAM_OPENAI_API_KEY, if set, gives it a separate key instead. This
// app's own OPENAI_API_KEY is only used when there is no hub key (deployed by itself).
const HUB_ENV = new URL('../../../../.env', import.meta.url);
const hubKey = () => (fs.existsSync(HUB_ENV) ? dotenv.parse(fs.readFileSync(HUB_ENV)).OPENAI_API_KEY : undefined);
export const OPENAI_API_KEY = process.env.BAM_OPENAI_API_KEY || hubKey() || process.env.OPENAI_API_KEY;

// Server-side only. The key never leaves this process. Wrapped by the hub's AI
// guardrails (lib/ai): kill switch, injection checks, output inspection and the
// AI audit log apply to every call, and every prompt starts with the security
// rules for untrusted content (Zawadie AI Governance Framework, section 8).
export const openai = guardClient(new OpenAI({
  apiKey: OPENAI_API_KEY,
  timeout: OPENAI_TIMEOUT_MS,
  maxRetries: 1
}), 'bam-local-agent', { policy: true });

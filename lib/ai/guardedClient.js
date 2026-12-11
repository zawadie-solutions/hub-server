// Wraps an OpenAI client so that every model call from a solution passes the
// same checks, in code and outside the model (Zawadie AI Governance
// Framework, section 8.3):
//
//   1. Kill switch: a suspended solution can't call the model at all.
//   2. Inbound: user, file and tool messages are checked for prompt
//      injection; a hit is logged (the solution's own prompts tell the
//      model to treat such content as data).
//   3. Outbound: every reply is inspected before the solution sees it.
//      Secrets and card numbers are hidden; a reply that repeats the system
//      prompt is replaced. JSON replies that the redaction would break, or
//      that leak the prompt, fail closed with an error.
//   4. Audit: each call, proposed tool call and finding is logged.
//
// Use: const openai = guardClient(new OpenAI(...), 'ombeni-ai');
const controls = require('./controls');
const audit = require('./audit');
const { detectInjection, inspectOutput, UNTRUSTED_CONTENT_POLICY } = require('./guardrails');

class OutputBlockedError extends Error {
  constructor(reason) {
    super(`The AI reply was blocked by Zawadie's output checks (${reason}).`);
    this.name = 'OutputBlockedError';
    this.code = 'AI_OUTPUT_BLOCKED';
    this.status = 502;
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n');
  return '';
}

// The confidential part of the prompt that a reply must not repeat. Content
// inside untrusted-data blocks (documents, web pages) is left out: quoting a
// source document in an answer is normal, not a leak.
function systemPromptOf(params) {
  const fromMessages = (params.messages || []).filter((m) => m.role === 'system' || m.role === 'developer').map((m) => textOf(m.content));
  if (typeof params.instructions === 'string') fromMessages.push(params.instructions);
  return fromMessages.join('\n').replace(/<<<UNTRUSTED_DATA[\s\S]*?END_UNTRUSTED_DATA>>>/g, ' ');
}

// Puts the security rules at the top of the first system message (or adds
// one), once. The caller's messages are not changed in place.
function withPolicy(params) {
  if (Array.isArray(params.messages)) {
    if (params.messages.some((m) => m.role === 'system' && textOf(m.content).includes(UNTRUSTED_CONTENT_POLICY))) return params;
    const first = params.messages[0];
    if (first && first.role === 'system' && typeof first.content === 'string') {
      return { ...params, messages: [{ ...first, content: `${UNTRUSTED_CONTENT_POLICY}\n\n${first.content}` }, ...params.messages.slice(1)] };
    }
    return { ...params, messages: [{ role: 'system', content: UNTRUSTED_CONTENT_POLICY }, ...params.messages] };
  }
  if ('input' in params) {
    const instructions = params.instructions ? `${UNTRUSTED_CONTENT_POLICY}\n\n${params.instructions}` : UNTRUSTED_CONTENT_POLICY;
    return { ...params, instructions };
  }
  return params;
}

// The client's own method, looked up at call time (so a test that patches the
// SDK's prototype still takes effect after wrapping).
function originalOf(target) {
  if (Object.prototype.hasOwnProperty.call(target, 'create')) {
    const own = target.create.bind(target);
    return own;
  }
  return (...args) => Object.getPrototypeOf(target).create.apply(target, args);
}

// Only what came from people, files and tools: the solution's own system
// prompt is trusted configuration.
function inboundTexts(params) {
  if (Array.isArray(params.messages)) {
    return params.messages.filter((m) => m.role === 'user' || m.role === 'tool').map((m) => textOf(m.content));
  }
  if (typeof params.input === 'string') return [params.input];
  if (Array.isArray(params.input)) return params.input.filter((m) => m.role !== 'system' && m.role !== 'developer').map((m) => textOf(m.content));
  return [];
}

function checkInbound(solution, params) {
  const signals = new Set();
  for (const t of inboundTexts(params)) for (const s of detectInjection(t).signals) signals.add(s);
  if (signals.size) audit.record({ solution, event: 'inbound-injection-signal', decision: 'flagged', detail: { signals: [...signals], model: params.model } });
}

function inspectText(solution, text, { systemPrompt, json }) {
  if (typeof text !== 'string' || !text) return text;
  const result = inspectOutput(text, { systemPrompt });
  if (!result.findings.length) return text;
  if (result.blocked) {
    audit.record({ solution, event: 'outbound-prompt-leak', decision: 'blocked', detail: { findings: result.findings } });
    if (json) throw new OutputBlockedError('it repeated internal instructions');
    return result.text;
  }
  if (json) {
    try {
      JSON.parse(result.text);
    } catch {
      audit.record({ solution, event: 'outbound-secret', decision: 'blocked', detail: { findings: result.findings } });
      throw new OutputBlockedError(`it contained ${result.findings.join(', ')}`);
    }
  }
  audit.record({ solution, event: 'outbound-secret', decision: 'redacted', detail: { findings: result.findings } });
  return result.text;
}

function guardChatCompletion(solution, create, opts) {
  return async function guardedCreate(rawParams, options) {
    controls.assertActive(solution);
    if (rawParams && rawParams.stream) throw new Error('Streaming replies are not supported by the Zawadie guardrails; ask without stream.');
    const params = opts.policy ? withPolicy(rawParams || {}) : rawParams;
    checkInbound(solution, params || {});
    const json = params?.response_format?.type === 'json_object' || params?.response_format?.type === 'json_schema';
    const systemPrompt = opts.protect ? `${opts.protect()}\n${opts.policy ? UNTRUSTED_CONTENT_POLICY : ''}` : systemPromptOf(params || {});
    let response;
    try {
      response = await create(params, options);
    } catch (err) {
      audit.record({ solution, event: 'model-call', decision: 'error', detail: { model: params?.model, error: String(err.message).slice(0, 200) } });
      throw err;
    }
    const toolNames = [];
    for (const choice of response?.choices || []) {
      const msg = choice.message;
      if (!msg) continue;
      if (typeof msg.content === 'string') msg.content = inspectText(solution, msg.content, { systemPrompt, json });
      for (const call of msg.tool_calls || []) {
        if (call.function) {
          toolNames.push(call.function.name);
          call.function.arguments = inspectText(solution, call.function.arguments, { systemPrompt, json: true });
        }
      }
    }
    audit.record({ solution, event: 'model-call', decision: 'allowed', detail: { model: params?.model, tools: toolNames.length ? toolNames : undefined, tokens: response?.usage?.total_tokens } });
    return response;
  };
}

function guardResponses(solution, create, opts) {
  return async function guardedResponsesCreate(rawParams, options) {
    controls.assertActive(solution);
    if (rawParams && rawParams.stream) throw new Error('Streaming replies are not supported by the Zawadie guardrails; ask without stream.');
    const params = opts.policy ? withPolicy(rawParams || {}) : rawParams;
    checkInbound(solution, params || {});
    const systemPrompt = opts.protect ? `${opts.protect()}\n${opts.policy ? UNTRUSTED_CONTENT_POLICY : ''}` : systemPromptOf(params || {});
    let response;
    try {
      response = await create(params, options);
    } catch (err) {
      audit.record({ solution, event: 'model-call', decision: 'error', detail: { model: params?.model, error: String(err.message).slice(0, 200) } });
      throw err;
    }
    if (typeof response?.output_text === 'string') {
      response.output_text = inspectText(solution, response.output_text, { systemPrompt, json: false });
    }
    for (const item of response?.output || []) {
      for (const part of item.content || []) {
        if (typeof part.text === 'string') part.text = inspectText(solution, part.text, { systemPrompt, json: false });
      }
    }
    audit.record({ solution, event: 'model-call', decision: 'allowed', detail: { model: params?.model, api: 'responses', tokens: response?.usage?.total_tokens } });
    return response;
  };
}

function guardEmbeddings(solution, create) {
  return async function guardedEmbeddingsCreate(params, options) {
    controls.assertActive(solution);
    return create(params, options);
  };
}

/**
 * Returns the same client with its model calls guarded.
 * Options:
 *   policy: true    - add UNTRUSTED_CONTENT_POLICY as the first system message of every call
 *   protect: () => string - the confidential instructions a reply must not repeat
 *                     (default: the call's system messages, minus untrusted-data blocks)
 */
function guardClient(client, solution, opts = {}) {
  if (!client || client.__zawadieGuarded) return client;
  if (client.chat?.completions?.create) {
    client.chat.completions.create = guardChatCompletion(solution, originalOf(client.chat.completions), opts);
  }
  if (client.responses?.create) {
    client.responses.create = guardResponses(solution, originalOf(client.responses), opts);
  }
  if (client.embeddings?.create) {
    client.embeddings.create = guardEmbeddings(solution, originalOf(client.embeddings));
  }
  Object.defineProperty(client, '__zawadieGuarded', { value: true });
  return client;
}

module.exports = { guardClient, OutputBlockedError };

/**
 * AI provider abstraction — lets each AI feature (bulk chore-detection,
 * AI completion review) be independently enabled/disabled and backed by
 * either Anthropic's API directly or OpenRouter.ai, chosen at install time.
 *
 * Callers pass a normalized `content` array of
 *   { type: 'text', text }  |  { type: 'image', mimeType, base64 }
 * and this module translates it to whichever provider's wire format.
 *
 * Env vars (per feature, featureKey is 'BULK_DETECT' or 'AI_REVIEW'):
 *   <featureKey>_ENABLED   'true'|'false' — feature on/off (default: true if a key is present)
 *   <featureKey>_PROVIDER  'anthropic'|'openrouter'|'openai_compat' (self-hosted; needs OPENAI_COMPAT_BASE_URL, optional OPENAI_COMPAT_API_KEY)
 *                          (was 'anthropic'|'openrouter' (default: 'anthropic')
 *   <featureKey>_MODEL     model string override for this feature
 *   ANTHROPIC_API_KEY      shared Anthropic key
 *   OPENROUTER_API_KEY     shared OpenRouter key
 *   OPENROUTER_MODEL       fallback model if <featureKey>_MODEL isn't set
 */

const Anthropic = require('@anthropic-ai/sdk');

let _anthropicClient = null;
function getAnthropicClient(apiKey) {
  if (_anthropicClient) return _anthropicClient;
  if (!apiKey) return null;
  _anthropicClient = new Anthropic({ apiKey });
  return _anthropicClient;
}

async function anthropicComplete({ apiKey, model, content, maxTokens, effort, timeoutMs }) {
  const client = getAnthropicClient(apiKey);
  if (!client) throw new Error('ANTHROPIC_API_KEY not configured');
  const blocks = content.map(b => b.type === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.base64 } }
    : { type: 'text', text: b.text });
  // THINKING (Claude 5.5 family): thinking is on by default and its tokens come out of max_tokens, so a
  // tight cap can leave NO text block. `effort` ('low'...) bounds it; callers also pass a generous maxTokens.
  const msg = await client.messages.create({
    model, max_tokens: maxTokens,
    ...(effort ? { output_config: { effort } } : {}),
    messages: [{ role: 'user', content: blocks }],
  }, timeoutMs ? { timeout: timeoutMs, maxRetries: 0 } : undefined);   // maxRetries 0: the fallback IS the retry
  // A safety classifier can decline with HTTP 200 and an empty/short content (stop_reason 'refusal').
  if (msg.stop_reason === 'refusal') {
    const err = new Error(`Model declined this request (refusal${msg.stop_details?.category ? ': ' + msg.stop_details.category : ''})`);
    err.code = 'REFUSAL';
    throw err;
  }
  // Reasoning-capable models emit a `thinking` block FIRST, so content[0] is not
  // necessarily text — indexing [0] blindly throws "Cannot read properties of
  // undefined". Find the text block. If max_tokens was fully consumed by thinking
  // there may be none at all, which is a distinct, reportable condition.
  // (2026-08-15 audit F-09 — reproduced live with claude-sonnet-5.)
  const textBlock = msg.content.find(b => b.type === 'text');
  if (!textBlock) {
    throw new Error(
      `No text block in response (blocks: ${msg.content.map(b => b.type).join(', ') || 'none'}; ` +
      `stop_reason=${msg.stop_reason}). If using a reasoning model, raise max_tokens.`
    );
  }
  return textBlock.text.trim();
}

// Shared OpenAI-style /chat/completions call. `openrouterComplete` uses it with OpenRouter's URL;
// `openaiCompatComplete` with a self-hosted server (Ollama / llama.cpp / vLLM) at OPENAI_COMPAT_BASE_URL.
async function openrouterComplete(args) {
  if (!args.apiKey) throw new Error('OPENROUTER_API_KEY not configured');
  return chatCompletions({ ...args, url: 'https://openrouter.ai/api/v1/chat/completions', label: 'OpenRouter', reasoning: true });
}

async function openaiCompatComplete(args) {
  const base = (process.env.OPENAI_COMPAT_BASE_URL || '').replace(/\/+$/, '');
  if (!base) throw new Error('OPENAI_COMPAT_BASE_URL not configured');
  return chatCompletions({ ...args, url: `${base}/chat/completions`, label: 'Self-hosted', reasoning: false });
}

async function chatCompletions({ apiKey, model, content, maxTokens, effort, timeoutMs, url, label, reasoning }) {
  const blocks = content.map(b => b.type === 'image'
    ? { type: 'image_url', image_url: { url: `data:${b.mimeType};base64,${b.base64}` } }
    : { type: 'text', text: b.text });
  const res = await fetch(url, {
    method: 'POST',
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    headers: {
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      // Bound thinking for reasoning models: with none, Qwen/GLM/MiniMax spent the whole token budget
      // thinking and returned no answer (2026-11-15 bake-off).
      // 'low' = a hard 1500-token thinking budget, not the vague effort level: Qwen at effort 'low' still spent ~10k
      // thinking tokens on an 8-photo batch (100s, cut off at 12k); with max_tokens 1500 it took 30s and finished.
      ...(reasoning && effort ? { reasoning: effort === 'low' ? { max_tokens: 1500 } : { effort } } : {}),
      messages: [{ role: 'user', content: blocks }],
    }),
  });
  if (!res.ok) throw new Error(`${label} error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${label} returned no content`);
  return text.trim();
}

// Anthropic's own model names, used as the default when provider='anthropic'
// and the caller didn't ask for a specific tier/model.
const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5';

function getProviderConfig(featureKey, { defaultModel } = {}) {
  const provider = (process.env[`${featureKey}_PROVIDER`] || 'anthropic').toLowerCase();
  const hasKey = provider === 'openrouter' ? !!process.env.OPENROUTER_API_KEY
    : provider === 'openai_compat' ? !!process.env.OPENAI_COMPAT_BASE_URL   // key optional for self-hosted
    : !!process.env.ANTHROPIC_API_KEY;
  // Default to enabled only if a key is present — an install that never ran the
  // wizard (or skipped this feature) shouldn't crash routes, it should just be off.
  const enabled = (process.env[`${featureKey}_ENABLED`] ?? (hasKey ? 'true' : 'false')) !== 'false';
  const model = process.env[`${featureKey}_MODEL`]
    || (provider === 'openrouter' ? process.env.OPENROUTER_MODEL : null)
    || defaultModel
    || ANTHROPIC_DEFAULT_MODEL;
  return {
    enabled: enabled && hasKey,
    provider,
    apiKey: provider === 'openrouter' ? process.env.OPENROUTER_API_KEY
      : provider === 'openai_compat' ? process.env.OPENAI_COMPAT_API_KEY
      : process.env.ANTHROPIC_API_KEY,
    model,
  };
}

/**
 * @param {'BULK_DETECT'|'AI_REVIEW'} featureKey
 * @param {{content: Array, maxTokens?: number, model?: string}} opts
 */
async function complete(featureKey, { content, maxTokens = 512, model, effort = 'low', meta } = {}) {
  const cfg = getProviderConfig(featureKey);
  if (!cfg.enabled) {
    const err = new Error(`${featureKey} is not enabled — run the setup wizard or set ${featureKey}_ENABLED=true with a provider API key`);
    err.code = 'FEATURE_DISABLED';
    throw err;
  }
  // Per-attempt timeouts so primary + fallback fit inside nginx's 120s proxy_read_timeout (75 + 40 = 115s).
  // Without them a hung primary uses the whole 120s and the fallback never gets to run.
  const PRIMARY_MS = Number(process.env.AI_PRIMARY_TIMEOUT_MS) || 75000;
  const FALLBACK_MS = Number(process.env.AI_FALLBACK_TIMEOUT_MS) || 40000;
  const run = (provider, apiKey, mdl, tokens = maxTokens, timeoutMs = PRIMARY_MS) => {
    if (meta) { meta.provider = provider; meta.model = mdl; }
    return ({ openrouter: openrouterComplete, openai_compat: openaiCompatComplete, anthropic: anthropicComplete }[provider])({ apiKey, model: mdl, content, maxTokens: tokens, effort, timeoutMs });
  };
  try {
    return await run(cfg.provider, cfg.apiKey, model || cfg.model);
  } catch (primaryErr) {
    // The SERVER decides where a request goes: clients send the job, not a provider.
    // If the configured provider errors (outage, credit, rate limit, bad model), retry
    // once on the other provider when it has a key. AI_FALLBACK=off disables this.
    if (process.env.AI_FALLBACK === 'off') throw primaryErr;
    // Free-tier OpenRouter-only installs have no Anthropic key: retry on OpenRouter with <feature>_FALLBACK_MODEL
    // (a second free model) because free models are often rate-limited upstream. Never fall back to a PAID model silently.
    const orOnly = cfg.provider === 'openrouter' && !process.env.ANTHROPIC_API_KEY;
    if (orOnly && !process.env[`${featureKey}_FALLBACK_MODEL`]) throw primaryErr;
    const other = cfg.provider === 'anthropic' ? 'openrouter' : (cfg.provider === 'openai_compat' && process.env.OPENROUTER_API_KEY ? 'openrouter' : (cfg.provider === 'openrouter' ? (orOnly ? 'openrouter' : 'anthropic') : 'anthropic'));
    const otherKey = other === 'openrouter' ? process.env.OPENROUTER_API_KEY : process.env.ANTHROPIC_API_KEY;
    if (!otherKey) throw primaryErr;
    // A DIFFERENT vendor makes a real fallback: bulk detect falls back to Qwen (tested 2026-11-15), the rest to Haiku.
    const orDefault = featureKey === 'BULK_DETECT' ? 'qwen/qwen3.7-flash' : 'anthropic/claude-haiku-5.5';
    const otherModel = other === 'openrouter'
      ? (process.env[`${featureKey}_FALLBACK_MODEL`] || process.env.OPENROUTER_FALLBACK_MODEL || orDefault)
      : (process.env[`${featureKey}_FALLBACK_MODEL`] || ANTHROPIC_DEFAULT_MODEL);
    console.warn(`[ai] ${featureKey} on ${cfg.provider} failed (${String(primaryErr.message).slice(0, 120)}) - retrying on ${other}/${otherModel}`);
    try {
      return await run(other, otherKey, otherModel, Math.max(maxTokens, 12000), FALLBACK_MS);
    } catch (fallbackErr) {
      fallbackErr.message = `${primaryErr.message} | fallback ${other}: ${fallbackErr.message}`;
      throw fallbackErr;
    }
  }
}

module.exports = { complete, getProviderConfig, ANTHROPIC_DEFAULT_MODEL };

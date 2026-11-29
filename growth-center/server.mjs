// server.mjs — optional zero-dependency server for the Growth Center.
//   • serves the static app (explicit allowlist only)
//   • persists the shared workspace to data/state.json (GET/PUT /api/state)
//   • stores an imported workbook at data/imported.json (GET/PUT /api/raw)
//   • proxies LLM calls so API keys stay server-side (POST /api/llm/anthropic|gemini).
//     The SERVER supplies the system prompt and tool list; the browser sends only
//     the conversation, so the key cannot be used as a general-purpose LLM.
// Security: binds 127.0.0.1 by default; API rejects foreign Host headers (DNS
// rebinding), cross-site Origins and non-JSON bodies (CSRF).
// Usage:  ANTHROPIC_API_KEY=... (or GEMINI_API_KEY=...) node server.mjs   → http://localhost:5173
import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOL_DEFS } from './js/analyst/tools.js';
import { SYSTEM_PROMPT } from './js/analyst/agent.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, ...(process.env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)]);
const STATE = join(ROOT, 'data', 'state.json');
const RAW = join(ROOT, 'data', 'imported.json');
const MAX_BODY = 25 * 1024 * 1024;
const MAX_MESSAGES = 200;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
// Static allowlist (lower-case, forward slashes). Everything else is 404.
const STATIC_FILES = new Set(['index.html', 'data/seed.json', 'data/plan.json']);
const STATIC_DIRS = ['js/', 'css/', 'vendor/', 'dist/'];
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const ANTHROPIC_TOOLS = TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
const stripSchema = (s) => (Array.isArray(s) ? s.map(stripSchema) : s && typeof s === 'object' ? Object.fromEntries(Object.entries(s).filter(([k]) => !['additionalProperties', 'minItems'].includes(k)).map(([k, v]) => [k, stripSchema(v)])) : s);
const GEMINI_TOOLS = [{ functionDeclarations: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, parameters: stripSchema(t.input_schema) })) }];

let _anthropic = null;
async function anthropicSdk() {
  const mod = await import('@anthropic-ai/sdk');
  if (!_anthropic) _anthropic = new mod.default();
  return { client: _anthropic, Anthropic: mod.default };
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const httpError = (status, message) => Object.assign(new Error(message), { status });
async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw httpError(415, 'Content-Type must be application/json');
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw httpError(413, 'Body too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw httpError(400, 'Invalid JSON'); }
}
async function atomicWrite(file, text) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await writeFile(tmp, text);
  await rename(tmp, file);
}
const llmInfo = () => ({ anthropic: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN), gemini: !!process.env.GEMINI_API_KEY, anthropicModel: ANTHROPIC_MODEL, geminiModel: GEMINI_MODEL });

/** Reject DNS-rebinding (foreign Host) and cross-site writes (foreign Origin). */
function guardApi(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) throw httpError(403, 'Host not allowed');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin) {
      let o;
      try { o = new URL(origin).host.toLowerCase(); } catch { throw httpError(403, 'Bad origin'); }
      if (o !== host) throw httpError(403, 'Cross-site request blocked');
    }
  }
}

async function api(req, res, path) {
  guardApi(req);
  if (path === '/api/state' && req.method === 'GET') {
    let overlay = null;
    if (existsSync(STATE)) { try { overlay = JSON.parse(await readFile(STATE, 'utf8')); } catch { overlay = null; } }
    return send(res, 200, { ok: true, overlay, hasRaw: existsSync(RAW), llm: llmInfo() });
  }
  if (path === '/api/state' && req.method === 'PUT') {
    const parsed = await readJson(req);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.tasks)) return send(res, 400, { ok: false, error: 'Invalid workspace' });
    await atomicWrite(STATE, JSON.stringify(parsed));
    return send(res, 200, { ok: true });
  }
  if (path === '/api/raw' && req.method === 'GET') {
    if (!existsSync(RAW)) return send(res, 404, { ok: false });
    return send(res, 200, await readFile(RAW, 'utf8'));
  }
  if (path === '/api/raw' && req.method === 'PUT') {
    const parsed = await readJson(req);
    if (parsed === null) { await rm(RAW, { force: true }); return send(res, 200, { ok: true }); }
    if (!parsed || typeof parsed !== 'object' || !parsed.campaigns || !parsed.registrations) return send(res, 400, { ok: false, error: 'Invalid dataset' });
    await atomicWrite(RAW, JSON.stringify(parsed));
    return send(res, 200, { ok: true });
  }
  if (path === '/api/llm/anthropic' && req.method === 'POST') {
    if (!llmInfo().anthropic) return send(res, 503, { error: 'ANTHROPIC_API_KEY not set on server' });
    const body = await readJson(req);
    if (!Array.isArray(body.messages) || !body.messages.length || body.messages.length > MAX_MESSAGES) return send(res, 400, { error: 'messages must be a non-empty array (max 200)' });
    // Server-owned system prompt, tools, model and limits; the browser sends only the conversation.
    const params = { model: ANTHROPIC_MODEL, max_tokens: 16000, system: SYSTEM_PROMPT, messages: body.messages, tools: ANTHROPIC_TOOLS, output_config: { effort: 'medium' } };
    const { client, Anthropic } = await anthropicSdk();
    try {
      // Server-side refusal fallback ("default" routes by refusal category).
      return send(res, 200, await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }));
    } catch (e) {
      if (e instanceof Anthropic.BadRequestError && /fallback/i.test(e.message)) {
        try { return send(res, 200, await client.messages.create(params)); } catch (e2) { e = e2; }
      }
      if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: 'Claude rate limit reached — wait a moment and retry.' });
      if (e instanceof Anthropic.AuthenticationError) return send(res, 401, { error: 'The server’s Anthropic credentials were rejected.' });
      if (e instanceof Anthropic.BadRequestError) { console.error(e.message); return send(res, 400, { error: 'Claude rejected the request (see server log).' }); }
      if (e instanceof Anthropic.APIError) { console.error(e.message); return send(res, 502, { error: 'Claude is unavailable right now — try again shortly.' }); }
      throw e;
    }
  }
  if (path === '/api/llm/gemini' && req.method === 'POST') {
    if (!process.env.GEMINI_API_KEY) return send(res, 503, { error: 'GEMINI_API_KEY not set on server' });
    const body = await readJson(req);
    if (!Array.isArray(body.contents) || !body.contents.length || body.contents.length > MAX_MESSAGES) return send(res, 400, { error: 'contents must be a non-empty array (max 200)' });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] }, contents: body.contents, tools: GEMINI_TOOLS }),
    });
    if (!r.ok) { console.error('Gemini', r.status, (await r.text()).slice(0, 300)); return send(res, r.status === 429 ? 429 : 502, { error: r.status === 429 ? 'Gemini rate limit reached.' : 'Gemini request failed (see server log).' }); }
    return send(res, 200, await r.text());
  }
  return send(res, 404, { ok: false, error: 'Unknown API route' });
}

function staticPath(pathname) {
  if (/[:\0]/.test(pathname)) return null; // NTFS alternate data streams, NUL
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^([/\\])+/, '').replace(/\\/g, '/');
  const key = rel.toLowerCase();
  if (key.startsWith('..') || key.includes('/../')) return null;
  if (!STATIC_FILES.has(key) && !STATIC_DIRS.some((d) => key.startsWith(d))) return null;
  const file = join(ROOT, rel);
  const back = relative(ROOT, file);
  if (back.startsWith('..') || isAbsolute(back)) return null;
  return file;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'Bad URL' }); }
    if (path.startsWith('/api/')) return await api(req, res, path);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    const file = staticPath(path);
    if (!file) return send(res, 404, 'Not found', 'text/plain');
    const st = await stat(file).catch(() => null);
    if (!st || !st.isFile()) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, await readFile(file), TYPES[extname(file).toLowerCase()] || 'application/octet-stream');
  } catch (e) {
    send(res, e.status || 500, { ok: false, error: e.status ? e.message : 'Server error' });
    if (!e.status) console.error(e);
  }
}).listen(PORT, HOST, () => console.log(`Growth Center on http://localhost:${PORT}  (bound to ${HOST}; LLM: ${JSON.stringify(llmInfo())})`));

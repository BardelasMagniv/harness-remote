import { randomUUID } from 'node:crypto';
import { createPaperclipHomeData, isUuid } from './paperclip-data.mjs';

const livePath = '/lk/live';
const runsPath = '/lk/runs';
const transcriptPath = /^\/lk\/runs\/([^/?]+)\/transcript$/;
const actionPath = /^\/lk\/(?:approvals\/([^/?]+)\/(approve|reject)|runs\/([^/?]+)\/(cancel))$/;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i;
const actionHeaders = new Set(['content-type', 'x-lk-action']);
const bodyLimit = 8 * 1024;
const noteLimit = 2000;
const maxWrites = 30;
const windowMs = 60_000;

function json(res, cors, status, data, extraHeaders = {}) {
  if (res.destroyed) return;
  res.writeHead(status, {
    ...cors, ...extraHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
  }).end(JSON.stringify(data));
}

async function actionBody(req, resource) {
  if (Number(req.headers['content-length']) > bodyLimit) return { status: 413, error: 'body_too_large' };
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > bodyLimit) return { status: 413, error: 'body_too_large' };
    chunks.push(chunk);
  }
  let body = {};
  if (bytes) {
    try { body = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
    catch { return { status: 400, error: 'invalid_json' }; }
  }
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
  if (!fields || (fields.length && (
    resource !== 'approvals' || fields.length !== 1 || fields[0] !== 'note'
    || typeof body.note !== 'string' || body.note.length > noteLimit
  ))) return { status: 400, error: 'invalid_body' };
  return { body: body.note === undefined ? {} : { decisionNote: body.note } };
}

export function createPaperclipHomeRpc({
  appOrigins, boardCookie, upstream, now = () => performance.now(), audit = entry => console.log(JSON.stringify(entry)),
}) {
  const data = createPaperclipHomeData(upstream);
  // All approved devices and app origins share one budget for this gate.
  const actionTimes = [];
  const active = new Set();
  function reserveWrite() {
    const current = now();
    while (actionTimes.length && current - actionTimes[0] >= windowMs) actionTimes.shift();
    if (actionTimes.length >= maxWrites) return Math.max(1, Math.ceil((actionTimes[0] + windowMs - current) / 1000));
    actionTimes.push(current);
    return 0;
  }

  // This function is only called after the existing Tailscale peer check.
  return function homeRpc(req, res, path) {
    const live = path === livePath;
    const runs = path === runsPath;
    const transcript = transcriptPath.exec(path);
    const read = live || runs || transcript;
    const route = read ? null : actionPath.exec(path);
    if (!read && !route) return false;
    return handle(req, res, live, runs, transcript, route);
  };

  async function handle(req, res, live, runs, transcript, route) {
    const read = live || runs || transcript;
    const allowedOrigin = appOrigins.has(req.headers.origin);
    const preflight = req.method === 'OPTIONS';
    const cors = { vary: preflight ? 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' : 'Origin' };
    if (allowedOrigin) cors['access-control-allow-origin'] = req.headers.origin;
    const method = read ? 'GET' : 'POST';
    const resource = route?.[1] !== undefined ? 'approvals' : 'runs';
    const verb = route?.[2] ?? route?.[4];
    const isWrite = !read && req.method === 'POST';
    const candidate = route?.[1] ?? route?.[3];
    const id = isUuid(candidate) ? candidate : null;
    let attemptId;
    const log = result => {
      if (isWrite) audit({
        event: 'lk_home_action', method: 'POST', route: `/lk/${resource}/:id/${verb}`, id, result, ...(attemptId && { attemptId }),
      });
    };
    const fail = (status, error, extra) => {
      log(error);
      json(res, cors, status, { error }, extra);
    };
    if (!allowedOrigin) return fail(403, 'origin_not_allowed');
    let before;
    if (live && req.url !== livePath) return fail(400, 'invalid_path');
    if (runs) {
      const match = /^\/lk\/runs(?:\?before=([\w-]{1,100}))?$/.exec(req.url);
      if (!match) return fail(400, 'invalid_path');
      before = match[1];
    }
    if (transcript && (!isUuid(transcript[1]) || req.url !== `/lk/runs/${transcript[1]}/transcript`)) return fail(400, 'invalid_path');
    if (!read) {
      if (!id) return fail(400, 'invalid_id');
      const raw = actionPath.exec(req.url);
      // The general gate normalizes paths for its policy checks. Do not
      // accept query strings, encoded paths, case aliases, or trailing slash.
      if (!raw || (raw[1] ?? raw[3])?.toLowerCase() !== id
        || (raw[2] ?? raw[4]) !== verb || (raw[1] !== undefined ? 'approvals' : 'runs') !== resource) {
        return fail(400, 'invalid_path');
      }
    }
    if (preflight) {
      const requested = req.headers['access-control-request-headers'];
      if (req.headers['access-control-request-method'] !== method
        || (requested !== undefined && (read || !requested.split(',').every(h => actionHeaders.has(h.trim().toLowerCase()))))) {
        return fail(403, 'preflight_not_allowed');
      }
      res.writeHead(204, {
        ...cors, 'access-control-allow-methods': method, 'cache-control': 'no-store',
        ...(!read && { 'access-control-allow-headers': 'content-type,x-lk-action' }),
      }).end();
      return;
    }
    if (req.method !== method) return fail(405, 'method_not_allowed', { allow: `${method}, OPTIONS` });

    if (read) {
      try {
        const cookie = await boardCookie();
        if (!cookie) throw new Error('Paperclip board credential unavailable');
        const value = live ? await data.live(cookie) : runs ? await data.runs(cookie, before) : await data.transcript(cookie, transcript[1]);
        if (!value) return fail(runs ? 400 : 404, runs ? 'invalid_cursor' : 'not_found');
        json(res, cors, 200, value);
      }
      catch { fail(502, 'paperclip_unavailable'); }
      return;
    }
    if (req.headers['x-lk-action'] !== '1') return fail(403, 'action_header_required');
    if (!jsonType.test(req.headers['content-type'] ?? '')) return fail(415, 'json_required');
    const retry = reserveWrite();
    if (retry) return fail(429, 'rate_limited', { 'retry-after': retry });
    let input;
    try { input = await actionBody(req, resource); }
    catch { return fail(400, 'invalid_body'); }
    if (input.status) return fail(input.status, input.error, input.status === 413 ? { connection: 'close' } : {});
    if (res.destroyed) return log('client_disconnected');
    const key = `${resource}:${id}`;
    if (active.has(key)) return fail(409, 'action_in_flight');
    active.add(key);
    try {
      const error = await data.action(resource, id, verb, input.body, await boardCookie(), () => {
        attemptId = randomUUID();
        log('dispatching');
      });
      if (error) return fail(error === 'not_found' ? 404 : 409, error);
      log('ok');
      json(res, cors, 200, { ok: true });
    } catch { fail(502, attemptId ? 'paperclip_outcome_unknown' : 'paperclip_unavailable'); }
    finally { active.delete(key); }
  }
}

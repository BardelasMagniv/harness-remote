import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createPaperclipHomeRpc } from './paperclip-home-rpc.mjs';

const desktop = 'lkchats://app';
const phone = 'http://localhost';
const board = { value: 'test-session=fake-board-secret' };
const authority = 'ax42.tail833b45.ts.net:8445';
const companyId = '93e67c76-dfd2-4183-a6f9-b4b6ec3c1398';
const uuid = suffix => `a0000000-0000-4000-a000-${String(suffix).padStart(12, '0')}`;
const foreignId = uuid(99);
const agentId = uuid(1);
const idle = uuid(2);
const paused = uuid(3);
const running = uuid(4);
const queued = uuid(5);
const issueId = uuid(6);
const approveId = uuid(7);
const rejectId = uuid(8);
const changedId = uuid(9);
const companyPath = `/api/companies/${companyId}`;
const engineGoal = 'f18d8a7a-e854-4209-a515-a6efcd77932e';
const createdAt = '2026-12-01T17:59:43.000Z';
const approvalPath = (id, verb = 'approve') => `/lk/approvals/${id}/${verb}`;
const cancelPath = id => `/lk/runs/${id}/cancel`;
const ready = { id: running, companyId, agentId, status: 'running', issueId, startedAt: '2026-12-01T18:00:00.000Z' };
const row = (id, status, owner = companyId) => ({ id, companyId: owner, status });
const json = (res, code, data) => res.writeHead(code, {
  'content-type': 'application/json', 'set-cookie': board.value,
}).end(JSON.stringify(data));

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

async function fixture(t, { cookie = board, beforeWrite, writeResult, writeStatus = 200 } = {}) {
  const events = [];
  const requests = [];
  const approvals = new Map([
    [approveId, row(approveId, 'pending')],
    [rejectId, row(rejectId, 'pending')],
    [changedId, row(changedId, 'revision_requested')],
    [foreignId, row(foreignId, 'pending', uuid(100))],
  ]);
  const runs = new Map([
    [running, ready], [queued, row(queued, 'queued')],
    [foreignId, row(foreignId, 'running', uuid(100))],
  ]);
  const upstreamPort = await listen(t, (req, res) => {
    void serveUpstream(req, res).catch(error => json(res, 500, { error: error.message }));
  });
  async function serveUpstream(req, res) {
    const pieces = [];
    for await (const chunk of req) pieces.push(chunk);
    const body = pieces.length ? JSON.parse(Buffer.concat(pieces)) : null;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.headers.cookie !== board.value) return json(res, 401, { error: 'board auth required' });
    if (req.url === `${companyPath}/agents`) return json(res, 200, [
      { ...row(agentId, 'running'), name: 'Engineering', adapterConfig: { token: 'must-not-leak' } },
      { ...row(idle, 'idle'), name: 'Marketing' },
      { ...row(paused, 'paused'), name: 'Support' },
      { ...row(uuid(11), 'idle', uuid(100)), name: 'Foreign agent' },
    ]);
    if (req.url === `${companyPath}/live-runs`) return json(res, 200, [
      { ...ready, agentName: 'ignored duplicate', execution: { label: 'Working', nextAction: 'secret-next-action' },
        contextSnapshot: { prompt: 'secret-prompt' }, toolOutput: 'secret-tool-output' },
      { ...row(queued, 'queued'), agentId, execution: { label: 'unknown secret label' } },
      { ...row(foreignId, 'running', uuid(100)), agentId },
      { ...row(uuid(10), 'succeeded'), agentId },
    ]);
    const issue = { ...row(issueId, 'in_progress'), identifier: 'LEA-83', title: 'Review proxy usage', goalId: engineGoal,
      description: 'do-not-relay-description' };
    if (req.url === `${companyPath}/issues`) return json(res, 200, [issue, { ...row(foreignId, 'todo', uuid(100)), identifier: 'LEA-99' }]);
    if (req.url === `${companyPath}/heartbeat-runs?limit=1000&summary=true`) return json(res, 200, [
      { ...ready, createdAt, contextSnapshot: { prompt: 'do-not-relay-prompt' } },
      { ...row(foreignId, 'running', uuid(100)), agentId, createdAt },
    ]);
    if (req.url === `/api/agents/${agentId}`) return json(res, 200, { ...row(agentId, 'running'), name: 'Engineering', adapterType: 'pi_local' });
    if (req.url === `/api/issues/${issueId}`) return json(res, 200, issue);
    if (req.url === `/api/heartbeat-runs/${running}/log?offset=0&limitBytes=256000&alignStartToRecord=true`) {
      const wrap = (stream, item) => JSON.stringify({ stream, chunk: `${JSON.stringify(item)}\n` });
      const end = (role, stopReason, text) => ({ type: 'message_end', message: { role, stopReason, content: [{ type: 'text', text }] } });
      return json(res, 200, { runId: running, content: [
        wrap('stdout', end('user', 'stop', 'private prompt')),
        wrap('stdout', end('assistant', 'toolUse', 'private intermediate output')),
        wrap('stderr', end('assistant', 'stop', 'private log output')),
        wrap('stdout', end('assistant', 'stop', 'A readable final answer.')),
      ].join('\n'), logRef: 'internal' });
    }
    const [, type, id, verb] = /^\/api\/(approvals|heartbeat-runs)\/([^/]+)(?:\/(approve|reject|cancel))?$/.exec(req.url) ?? [];
    const source = type === 'approvals' ? approvals : runs;
    if (!source.has(id)) return json(res, 404, { secret: 'opaque upstream error' });
    if (req.method === 'GET' && !verb) return json(res, 200, type === 'heartbeat-runs' && id === running
      ? { ...source.get(id), createdAt, logBytes: 1234 } : source.get(id));
    if (req.method === 'POST' && (type === 'approvals' ? verb !== 'cancel' : verb === 'cancel')) {
      if (beforeWrite) await beforeWrite();
      const status = { approve: 'approved', reject: 'rejected', cancel: 'cancelled' }[verb];
      const result = { ...source.get(id), status, secret: 'opaque upstream result' };
      source.set(id, result);
      return json(res, writeStatus, writeResult ? writeResult(result) : result);
    }
    return json(res, 405, {});
  }
  let clock = 0;
  const rpc = createPaperclipHomeRpc({
    appOrigins: new Set([desktop, phone]), boardCookie: async () => cookie,
    upstream: { port: upstreamPort }, audit: event => events.push(event), now: () => clock,
  });
  const gatePort = await listen(t, (req, res) => {
    // The deployed proxy performs the existing peer check before dispatch
    // and passes a normalized path. Exact aliases are rejected by the RPC.
    const path = decodeURIComponent(req.url.split('?', 1)[0]).toLowerCase().replace(/\/$/, '');
    if (!rpc(req, res, path)) res.writeHead(404).end();
  });
  const fetchGate = (path, init) => fetch(`http://127.0.0.1:${gatePort}${path}`, init);
  const post = (path, { origin = desktop, headers, body = '{}' } = {}) =>
    fetchGate(path, {
      method: 'POST', headers: { origin, 'x-lk-action': '1', 'content-type': 'application/json', ...headers }, body,
    });
  const writes = () => requests.filter(request => request.method === 'POST');
  return { fetchGate, post, requests, events, writes, advance: ms => { clock += ms; } };
}

async function expectError(response, status, error, origin = desktop) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(await response.json(), { error });
}

test('Live returns only the allowlisted running/queued/agent fields and fixed execution label', async t => {
  const gate = await fixture(t);
  const response = await gate.fetchGate('/lk/live', { headers: { origin: desktop, cookie: 'client-cookie=unused' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), desktop);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.deepEqual(await response.json(), {
    runs: [
      { runId: running, agentId, agentName: 'Engineering', issueKey: 'LEA-83', issueTitle: 'Review proxy usage', goalNumber: 8,
        startedAt: ready.startedAt, status: 'running', summary: 'Working' },
      { runId: queued, agentId, agentName: 'Engineering', issueKey: null, issueTitle: null, goalNumber: null,
        startedAt: null, status: 'queued', summary: null },
    ],
    agents: [
      { id: agentId, name: 'Engineering', status: 'running' },
      { id: idle, name: 'Marketing', status: 'idle' },
      { id: paused, name: 'Support', status: 'paused' },
    ],
    tasks: [{ issueKey: 'LEA-83', issueTitle: 'Review proxy usage', goalNumber: 8 }],
    ceo: { sessionId: null, alerts: [] },
  });
  assert.equal(gate.requests.length, 3);
  assert.ok(gate.requests.every(req => req.method === 'GET' && req.headers.cookie === board.value));
  await expectError(await gate.fetchGate('/lk/live', { headers: { origin: 'http://localhost:1234' } }),
    403, 'origin_not_allowed', null);
  assert.equal(gate.requests.length, 3);
});

test('Company history scopes rows and provides only final assistant answers to app origins', async t => {
  const gate = await fixture(t);
  const headers = { origin: desktop };
  const history = await gate.fetchGate('/lk/runs', { headers });
  assert.equal(history.status, 200);
  const run = { runId: running, agentId, agentName: 'Engineering', issueKey: 'LEA-83',
    issueTitle: 'Review proxy usage', goalNumber: 8, status: 'running', startedAt: ready.startedAt, createdAt };
  assert.deepEqual(await history.json(), { groups: [{ agentId, agentName: 'Engineering', runs: [run] }], next: null, historyLimited: false });
  const transcript = await gate.fetchGate(`/lk/runs/${running}/transcript`, { headers: { origin: phone } });
  assert.equal(transcript.status, 200);
  assert.equal(transcript.headers.get('cache-control'), 'no-store');
  assert.equal(transcript.headers.get('set-cookie'), null);
  assert.deepEqual(await transcript.json(), { run, available: true, truncated: false, messages: [{ role: 'assistant', text: 'A readable final answer.' }] });
  await expectError(await gate.fetchGate(`/lk/runs/${foreignId}/transcript`, { headers }), 404, 'not_found');
  await expectError(await gate.fetchGate('/lk/runs?before=invalid', { headers }), 400, 'invalid_cursor');
  await expectError(await gate.fetchGate(`/lk/runs/${running}/transcript?raw=true`, { headers }), 400, 'invalid_path');
  await expectError(await gate.fetchGate(`/lk/runs/${running}/transcript`), 403, 'origin_not_allowed', null);
});

test('Allowed app origins can approve, reject, or cancel and receive no upstream secrets', async t => {
  const gate = await fixture(t);
  for (const [path, input, origin] of [
    [approvalPath(approveId.toUpperCase()), { body: '{"note":"Approved from Home"}', headers: {
      cookie: 'untrusted=client-cookie', authorization: 'Bearer not-the-board', 'x-extra': 'do-not-forward',
    } }, desktop],
    [approvalPath(rejectId, 'reject'), { body: '' }, phone],
    [cancelPath(running), {}, desktop],
  ]) {
    const response = await gate.post(path, { origin, ...input });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('access-control-allow-credentials'), null);
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.deepEqual(gate.writes().map(req => [req.url, req.body]), [
    [`/api/approvals/${approveId}/approve`, { decisionNote: 'Approved from Home' }],
    [`/api/approvals/${rejectId}/reject`, {}],
    [`/api/heartbeat-runs/${running}/cancel`, {}],
  ]);
  for (const { headers } of gate.writes()) {
    assert.equal(headers.cookie, board.value);
    assert.equal(headers.origin, `https://${authority}`);
    assert.equal(headers['x-forwarded-host'], authority);
    assert.equal(headers['content-type'], 'application/json');
    for (const name of ['authorization', 'x-extra', 'x-lk-action']) assert.equal(headers[name], undefined);
  }
  assert.deepEqual(gate.events.map(({ method, route, id, result }) => [method, route, id, result]), [
    ['POST', '/lk/approvals/:id/approve', approveId, 'dispatching'],
    ['POST', '/lk/approvals/:id/approve', approveId, 'ok'],
    ['POST', '/lk/approvals/:id/reject', rejectId, 'dispatching'],
    ['POST', '/lk/approvals/:id/reject', rejectId, 'ok'],
    ['POST', '/lk/runs/:id/cancel', running, 'dispatching'],
    ['POST', '/lk/runs/:id/cancel', running, 'ok'],
  ]);
  for (let i = 0; i < 6; i += 2) {
    assert.match(gate.events[i].attemptId, /^[0-9a-f-]{36}$/);
    assert.equal(gate.events[i].attemptId, gate.events[i + 1].attemptId);
  }
  assert.doesNotMatch(JSON.stringify(gate.events), /fake-board-secret|Approved from Home/);
});

test('Invalid callers, methods, IDs, aliases and bodies are stopped before Paperclip', async t => {
  const gate = await fixture(t);
  const path = approvalPath(approveId);
  await expectError(await gate.post(path, { origin: 'https://evil.invalid' }), 403, 'origin_not_allowed', null);
  await expectError(await gate.post(path, { origin: 'http://localhost:8445' }), 403, 'origin_not_allowed', null);
  await expectError(await gate.fetchGate(path, { method: 'POST' }), 403, 'origin_not_allowed', null);
  await expectError(await gate.fetchGate(path, { method: 'POST', headers: {
    origin: desktop, 'content-type': 'application/json',
  }, body: '{}' }), 403, 'action_header_required');
  await expectError(await gate.post(path, { headers: { 'x-lk-action': '0' } }), 403, 'action_header_required');
  await expectError(await gate.post(approvalPath('not-a-uuid')), 400, 'invalid_id');
  await expectError(await gate.post(path, { headers: { 'content-type': 'text/plain' } }), 415, 'json_required');
  await expectError(await gate.post(path, { body: '{' }), 400, 'invalid_json');
  await expectError(await gate.post(path, { body: '{"note":"text","other":true}' }), 400, 'invalid_body');
  await expectError(await gate.post(path, { body: '{"note":true}' }), 400, 'invalid_body');
  await expectError(await gate.post(path, { body: JSON.stringify({ note: 'x'.repeat(2001) }) }), 400, 'invalid_body');
  await expectError(await gate.post(path, { body: JSON.stringify({ note: 'x'.repeat(8192) }) }), 413, 'body_too_large');
  await expectError(await gate.post(cancelPath(running), { body: '{"note":"no"}' }), 400, 'invalid_body');
  await expectError(await gate.fetchGate(path, { headers: { origin: desktop } }), 405, 'method_not_allowed');
  for (const alias of [`${path}?q=1`, `${path}/`, path.replace('approve', 'Approve'), path.replace('approve', '%61pprove')]) {
    await expectError(await gate.post(alias), 400, 'invalid_path');
  }
  assert.equal((await gate.post(`/lk/approvals/${approveId}/request-revision`)).status, 404);
  assert.equal(gate.requests.length, 0);
  assert.ok(gate.events.some(event => event.id === null && event.result === 'invalid_id'));
});

test('Wrong company, missing record, revised/resolved approval and queued/stopped run never mutate', async t => {
  const gate = await fixture(t);
  await expectError(await gate.post(approvalPath(foreignId)), 404, 'not_found');
  await expectError(await gate.post(cancelPath(foreignId)), 404, 'not_found');
  await expectError(await gate.post(approvalPath(uuid(404))), 404, 'not_found');
  await expectError(await gate.post(approvalPath(changedId)), 409, 'approval_not_pending');
  await expectError(await gate.post(cancelPath(queued)), 409, 'run_not_running');
  assert.deepEqual(gate.writes(), []);
  assert.equal((await gate.post(approvalPath(approveId))).status, 200);
  await expectError(await gate.post(approvalPath(approveId, 'reject')), 409, 'approval_not_pending');
  assert.equal((await gate.post(cancelPath(running))).status, 200);
  await expectError(await gate.post(cancelPath(running)), 409, 'run_not_running');
  assert.equal(gate.writes().length, 2);
});

test('Preflight grants only explicit origins, requested methods and allowlisted action headers', async t => {
  const gate = await fixture(t);
  const preflight = (path, origin, method, headers) => gate.fetchGate(path, {
    method: 'OPTIONS', headers: { origin, 'access-control-request-method': method,
      ...(headers !== undefined && { 'access-control-request-headers': headers }),
    },
  });
  for (const origin of [phone, desktop]) {
    const response = await preflight(approvalPath(approveId), origin, 'POST', 'content-type, X-LK-Action');
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-methods'), 'POST');
    assert.equal(response.headers.get('access-control-allow-headers'), 'content-type,x-lk-action');
    assert.match(response.headers.get('vary'), /Access-Control-Request-Headers/);
  }
  const live = await preflight('/lk/live', desktop, 'GET');
  assert.equal(live.status, 204);
  assert.equal(live.headers.get('access-control-allow-methods'), 'GET');
  assert.equal(live.headers.get('access-control-allow-headers'), null);
  await expectError(await preflight(cancelPath(running), 'null', 'POST', 'content-type,x-lk-action'),
    403, 'origin_not_allowed', null);
  await expectError(await preflight(cancelPath(running), desktop, 'GET', 'x-lk-action'),
    403, 'preflight_not_allowed');
  await expectError(await preflight(cancelPath(running), desktop, 'POST', 'authorization,x-lk-action'),
    403, 'preflight_not_allowed');
  assert.equal(gate.requests.length, 0);
  assert.equal(gate.events.length, 0);
});

test('No configured board credential means no upstream request', async t => {
  const gate = await fixture(t, { cookie: null });
  await expectError(await gate.post(approvalPath(approveId)), 502, 'paperclip_unavailable');
  await expectError(await gate.fetchGate('/lk/live', { headers: { origin: desktop } }), 502, 'paperclip_unavailable');
  assert.equal(gate.requests.length, 0);
});

test('A malformed approval response after dispatch is an unknown outcome, not a stale record', async t => {
  const gate = await fixture(t, { writeResult: () => null });
  await expectError(await gate.post(approvalPath(approveId)), 502, 'paperclip_outcome_unknown');
  assert.deepEqual(gate.events.map(event => event.result), ['dispatching', 'paperclip_outcome_unknown']);
  assert.equal(gate.events[0].attemptId, gate.events[1].attemptId);
  assert.equal(gate.writes().length, 1);
});

test('An upstream stop conflict is an unknown outcome, not a stale run', async t => {
  const gate = await fixture(t, { writeStatus: 409, writeResult: () => ({ code: 'adapter_stop_pending' }) });
  await expectError(await gate.post(cancelPath(running)), 502, 'paperclip_outcome_unknown');
  assert.deepEqual(gate.events.map(event => event.result), ['dispatching', 'paperclip_outcome_unknown']);
  assert.equal(gate.writes().length, 1);
});

test('The app origins share the 30/min write budget; expiry permits another request', async t => {
  const gate = await fixture(t);
  for (let i = 0; i < 30; i++) {
    const origin = i % 2 === 0 ? phone : desktop;
    await expectError(await gate.post(approvalPath(uuid(404)), { origin }), 404, 'not_found', origin);
  }
  const limited = await gate.post(approvalPath(approveId));
  assert.equal(limited.headers.get('retry-after'), '60');
  await expectError(limited, 429, 'rate_limited');
  assert.equal(gate.requests.length, 30);
  gate.advance(60_000);
  assert.equal((await gate.post(approvalPath(approveId))).status, 200);
});

test('Overlapping app requests cannot both act on the same record', async t => {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const gate = await fixture(t, { beforeWrite: async () => { reached.resolve(); await release.promise; } });
  const approve = gate.post(approvalPath(approveId));
  await reached.promise;
  try {
    await expectError(await gate.post(approvalPath(approveId, 'reject'), { origin: phone }), 409, 'action_in_flight', phone);
  } finally {
    release.resolve();
  }
  assert.equal((await approve).status, 200);
  assert.equal(gate.writes().length, 1);
});

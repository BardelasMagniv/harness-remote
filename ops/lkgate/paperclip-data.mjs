import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { companyId as homeCompanyId, companyTask, createCompanyVisibility } from './company-visibility.mjs';

export const companyPrefix = 'LEA';
const homeCompanyPath = `/api/companies/${homeCompanyId}`;
const authority = 'ax42.tail833b45.ts.net:8445';
const limit = 8 * 1024 * 1024;
const inboxLimit = 50;
const liveRunStatuses = new Set(['queued', 'running']);
const agentStatuses = new Set(['active', 'paused', 'idle', 'running', 'error', 'pending_approval', 'terminated']);
// These labels are server-authored in Paperclip's execution projection. No
// free-form nextAction, event text, prompt, tool output, or log is relayed.
const executionLabels = new Set([
  'Queued', 'Working', 'Finishing', 'Confirming execution', 'Checking recovery', 'Reconnecting',
  'Waiting for access', 'Waiting for answer', 'Waiting for maintenance', 'Waiting for server restart',
  'Waiting for previous run to stop', 'Waiting for Muse', 'Waiting for Dot',
  'Waiting for AI subscription', 'Waiting for usage limit reset', 'Waiting for workspace', 'Retry scheduled',
  'Continuation queued', 'Continued in another run', 'Recovery needed', 'Stopped',
]);
const openIssueStatuses = {
  backlog: 'Backlog', todo: 'To do', in_progress: 'In progress', in_review: 'In review', blocked: 'Blocked',
};

export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export async function boardCookie() {
  let text;
  try { text = await readFile('/etc/lkgate/paperclip.env', 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const values = text.split(/\r?\n/).filter(line => line.startsWith('PAPERCLIP_BOARD_COOKIE='));
  if (values.length !== 1) throw new Error('Invalid Paperclip credential configuration');
  let value = values[0].slice('PAPERCLIP_BOARD_COOKIE='.length).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+=[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]+$/.test(value)) {
    throw new Error('Invalid Paperclip credential configuration');
  }
  return { value, name: value.slice(0, value.indexOf('=')) };
}

export async function readBody(response, maxBytes = limit) {
  const parts = [];
  let bytes = 0;
  for await (const part of response) {
    bytes += part.length;
    if (bytes > maxBytes) throw new Error('Paperclip response exceeded size limit');
    parts.push(part);
  }
  return Buffer.concat(parts, bytes).toString('utf8');
}

async function upstream(path, cookie, optionalStatus, { port = 3100, publicAuthority = authority, body } = {}) {
  const response = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers: {
      host: publicAuthority, 'x-forwarded-host': publicAuthority, 'x-forwarded-proto': 'https',
      'accept-encoding': 'identity', ...(cookie && { cookie: cookie.value }),
      ...(body !== undefined && {
        origin: `https://${publicAuthority}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
      }),
    } }, resolve);
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy());
    req.end(body);
  });
  if (response.statusCode !== 200 || response.headers['content-encoding']) {
    response.resume();
    if (response.statusCode === optionalStatus) return null;
    throw new Error('Paperclip API unavailable');
  }
  return await readBody(response);
}

export async function api(path, cookie, optionalStatus, options) {
  const body = await upstream(path, cookie, optionalStatus, options);
  return body === null ? null : JSON.parse(body);
}

const label = (text, max) => typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max) : '';

function isoDate(value) {
  const millis = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

export function createPaperclipHomeData(options) {
  const read = (path, cookie, optionalStatus) => api(path, cookie, optionalStatus, options);
  const belongs = row => row?.companyId === homeCompanyId;
  const findResource = (row, id) => belongs(row) && row.id === id;
  const visibility = createCompanyVisibility(read);
  return {
    runs: visibility.runs,
    transcript: visibility.transcript,
    async live(cookie) {
      if (!cookie) throw new Error('Paperclip board credential unavailable');
      const [people, runRows, { issues, ceo }] = await Promise.all([
        read(`${homeCompanyPath}/agents`, cookie), read(`${homeCompanyPath}/live-runs`, cookie),
        visibility.liveMetadata(cookie).catch(() => ({ issues: [], ceo: null })),
      ]);
      const agents = people.filter(a => belongs(a) && isUuid(a.id) && agentStatuses.has(a.status))
        .map(a => ({ id: a.id, name: label(a.name, 100) || 'Unnamed agent', status: a.status }));
      const names = new Map(agents.map(agent => [agent.id, agent.name]));
      const runs = runRows.filter(run => belongs(run) && isUuid(run.id) && names.has(run.agentId) && liveRunStatuses.has(run.status));
      const tasks = new Map(issues.map(issue => [issue.id, companyTask(issue)]));
      return { runs: runs.map(run => ({
        runId: run.id, agentId: run.agentId, agentName: names.get(run.agentId),
        ...(tasks.get(run.issueId) ?? companyTask()),
        startedAt: isoDate(run.startedAt), status: run.status,
        summary: executionLabels.has(run.execution?.label) ? run.execution.label : null,
      })), agents, tasks: [...tasks.values()], ceo };
    },

    async action(resource, id, verb, body, cookie, beforeDispatch) {
      if (!cookie) throw new Error('Paperclip board credential unavailable');
      const approval = resource === 'approvals';
      const path = `/api/${approval ? 'approvals' : 'heartbeat-runs'}/${id}`;
      const required = approval ? 'pending' : 'running';
      const stale = approval ? 'approval_not_pending' : 'run_not_running';
      const row = await read(path, cookie, 404);
      if (!findResource(row, id)) return 'not_found';
      if (typeof row.status !== 'string') throw new Error('Unexpected Paperclip resource status');
      if (row.status !== required) return stale;
      beforeDispatch();
      // Native 409 can mean that Stop was requested but has not settled, not
      // that the run was already inactive. Treat all unconfirmed writes alike.
      const result = await api(`${path}/${verb}`, cookie, undefined, { ...options, body: JSON.stringify(body) });
      const expected = approval ? (verb === 'approve' ? 'approved' : 'rejected') : 'cancelled';
      // The native run cancellation handler explicitly returns null on a no-op.
      if (!approval && result === null) return stale;
      if (!findResource(result, id) || typeof result.status !== 'string') throw new Error('Unexpected Paperclip action response');
      if (result.status === required) throw new Error('Paperclip did not confirm action');
      return result.status === expected ? null : stale;
    },
  };
}

async function company(cookie) {
  if (!cookie) throw new Error('Paperclip board credential unavailable');
  const companies = await api('/api/companies', cookie);
  const row = companies.find(item => item.id === homeCompanyId && item.issuePrefix === companyPrefix);
  if (!row || typeof row.id !== 'string' || typeof row.name !== 'string') throw new Error('Paperclip company not found');
  return { id: row.id, name: row.name, prefix: companyPrefix };
}

async function agents(path, cookie) {
  const rows = await api(`${path}/agents`, cookie);
  return rows.map(a => ({ id: a.id, name: a.name, role: a.role, status: a.status, lastActiveAt: a.lastHeartbeatAt ?? null, chatRef: a.urlKey || a.id }));
}

export async function paperclipAgents(cookie) {
  const selected = await company(cookie);
  return agents(`/api/companies/${encodeURIComponent(selected.id)}`, cookie);
}

function inboxItems(prefix, approvals, decisions, issues) {
  const items = [];
  const push = (kind, row, title, subtitle, path) => {
    const updatedAt = row.updatedAt ?? row.createdAt;
    items.push({ kind, id: row.id, title, subtitle, updatedAt, path: `/${prefix}/${path}`,
      ...(kind === 'approval' && { status: row.status }),
    });
  };
  for (const approval of approvals) {
    const title = [approval.payload?.title, approval.payload?.name].find(value => typeof value === 'string' && value.trim())
      || approval.type.replace(/_/g, ' ').replace(/^./, ch => ch.toUpperCase());
    push('approval', approval, title, approval.status === 'revision_requested' ? 'Revision requested' : 'Approval requested',
      `approvals/${encodeURIComponent(approval.id)}`);
  }
  for (const decision of decisions) {
    push('decision', decision, decision.title, 'Decision requested', `decisions?decisionId=${encodeURIComponent(decision.id)}`);
  }
  for (const issue of issues) {
    const ref = issue.identifier || issue.id;
    push('issue', issue, issue.title, `${ref} · ${openIssueStatuses[issue.status]}`, `issues/${encodeURIComponent(ref)}`);
  }
  return items.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    || left.id.localeCompare(right.id)).slice(0, inboxLimit);
}

export async function paperclipSummary(cookie) {
  const selected = await company(cookie);
  const path = `/api/companies/${encodeURIComponent(selected.id)}`;
  const [people, conversations, approvalRows, decisions, issues, costs] = await Promise.all([
    agents(path, cookie), api(`${path}/chats`, cookie, 404),
    api(`${path}/approvals`, cookie), api(`${path}/decisions?status=open&limit=100`, cookie),
    api(`${path}/issues?assigneeUserId=me&status=${Object.keys(openIssueStatuses).join(',')}&view=compact&limit=${inboxLimit}&sortField=updated&sortDir=desc`, cookie),
    api(`${path}/costs/summary?period=month`, cookie).catch(() => null),
  ]);
  // Keep Paperclip's Pending tab coverage. Only literal pending rows can be
  // resolved inline from the app; revision_requested stays in the board Inbox.
  const approvals = approvalRows.filter(row => row.status === 'pending' || row.status === 'revision_requested');
  const items = inboxItems(selected.prefix, approvals, decisions, issues);
  const byId = new Map(people.map(person => [person.id, person]));
  const chats = (conversations ?? []).flatMap(chat => {
    const agent = byId.get(chat.conversationAgentId);
    return agent ? [{ agentRef: agent.chatRef, agentName: agent.name, title: chat.title, updatedAt: chat.updatedAt, unread: chat.isUnreadForMe === true }] : [];
  });
  return {
    company: selected, inbox: { count: items.length, items }, approvals: { pending: approvals.length }, agents: people, chats,
    spend: Number.isSafeInteger(costs?.spendCents) ? { monthCents: costs.spendCents } : null,
  };
}

// Source-level guard for upgrades; the headless smoke additionally checks
// that these exact markers resolve against the rendered desktop/mobile shell.
export async function paperclipSelftest(cookie) {
  const html = await upstream('/', cookie);
  const asset = html.match(/<script\b[^>]*\bsrc="(\/assets\/index-[a-zA-Z0-9_-]+\.js)"/i)?.[1];
  if (!asset) throw new Error('Paperclip entry bundle not found');
  const bundle = await upstream(asset, cookie);
  const groups = {
    desktopSidebar: ['sidebar-shell'], mobileSidebar: ['app-main-row', 'data-sidebar-account'],
    topBar: ['app-breadcrumb'], mobileBottomNav: ['mobile-bottom-nav', 'MobileBottomNav'],
    companySwitcher: ['BuiltinCompanyMenu', 'switcher'], content: ['main-content'],
    // The Tasks header itself is in a lazy route chunk; verify it in Chrome.
    newTask: ['design-sidebar-new-task', 'New Task'],
  };
  const selectors = Object.fromEntries(Object.entries(groups).map(([key, markers]) => [key, markers.every(marker => bundle.includes(marker))]));
  return { ok: Object.values(selectors).every(Boolean), selectors };
}

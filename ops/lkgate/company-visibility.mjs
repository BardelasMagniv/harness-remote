import { open } from 'node:fs/promises';

export const companyId = '93e67c76-dfd2-4183-a6f9-b4b6ec3c1398';
const company = `/api/companies/${companyId}`;
const mission = '7468dbb7-9433-49af-996b-2c3588c60725';
const ceo = '57b1e592-732a-4eb4-9c9d-f57ba9b8fb69';
const engineering = 'cbf74c42-824b-4dd8-89b8-800edc615351';
const departments = [
  [engineering, 'Engineering'], ['06e34e18-54dd-45d2-808b-43d0e6078ca8', 'Support'],
  ['f52123a4-571c-4c66-993c-2a63e7a08ed8', 'Marketing'], ['1674a6a8-15a1-4961-9e2c-e192a9d28365', 'Sales'],
  ['0c111728-5e27-4d5f-9993-071d7faad3f1', 'Analyst'],
];
const jerusalemDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem' });
// Board-assigned numbers; a sorted list's position is not a goal's identity.
const goalNumbers = new Map([
  ['92af8a2e-a91b-47ce-8682-28a24118d01e', 1], ['0711ac48-fa90-4169-be69-9a1c5c73b83f', 2],
  ['95a6ee23-b092-4725-9172-8e010280106e', 3], ['bb1a3846-fb7e-4009-b4ac-063a5ccf396a', 4],
  ['cb06f769-441a-4ac2-b44c-5c941b639990', 5], ['fa950fe3-86a6-418c-ab1a-e2f5bb6d001a', 6],
  ['6f5c4343-7673-4cce-9f18-d26804767d3c', 7], ['f18d8a7a-e854-4209-a515-a6efcd77932e', 8],
]);
const pageSize = 60;
const runLimit = 1000; // Installed Paperclip company endpoint's maximum.
const reportAge = 7 * 86400_000;
const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const sessionId = value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const issueKey = value => typeof value === 'string' && /^LEA-\d{1,12}$/.test(value);
const belongs = row => row?.companyId === companyId && isUuid(row.id);
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const clean = (value, max) => typeof value === 'string' ? value.slice(0, max).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : '';
const transcriptText = value => typeof value === 'string'
  ? value.slice(0, 18_000).replace(/(?![\n\r\t])[\p{Cc}\p{Cf}]/gu, '').trim() : '';
const compareRuns = (a, b) => b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId);
const taskLabel = task => `${task.issueKey} · ${task.issueTitle}${task.goalNumber ? ` · Goal ${task.goalNumber}` : ' · No goal linked'}`;
const goalNumber = issue => goalNumbers.get(issue?.goalId) ?? null;
const task = issue => ({ issueKey: issue?.identifier ?? null, issueTitle: clean(issue?.title, 240) || null, goalNumber: goalNumber(issue) });

const projectionRoot = '/var/lib/lkgate';
async function fileText(name) {
  try {
    const file = await open(`${projectionRoot}/${name}`, 'r');
    try {
      // Bound even if the writer replaces the file while a read is in progress.
      const buffer = Buffer.allocUnsafe(96 * 1024 + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead < buffer.length ? buffer.toString('utf8', 0, bytesRead) : '';
    } finally { await file.close(); }
  } catch (error) { if (error.code !== 'ENOENT') console.warn('Company projection unavailable:', name, error.code); return ''; }
}
async function fileJson(file) { try { return JSON.parse(await fileText(file)); } catch { return null; } }
async function ceoHome() {
  const [source, alerts] = await Promise.all([fileText('ceo-session-id'), fileJson('ceo-alerts.json')]);
  const id = source.trim();
  return { sessionId: sessionId(id) ? id : null, alerts: Array.isArray(alerts) ? alerts.slice(-12).flatMap(row => {
    const text = clean(row?.text, 600), at = date(row?.at), id = clean(row?.id, 128);
    return text && at && id ? [{ id, at, text }] : [];
  }) : [] };
}

function issued(rows) {
  if (!Array.isArray(rows)) throw new Error('Unexpected issue list');
  return rows.filter(row => belongs(row) && issueKey(row.identifier));
}
function people(rows) {
  if (!Array.isArray(rows)) throw new Error('Unexpected agent list');
  return rows.filter(belongs).map(row => ({ id: row.id, name: clean(row.name, 100) || 'Unnamed agent', status: clean(row.status, 32) }));
}
function runView(row, agent, issue) {
  return { runId: row.id, agentId: agent.id, agentName: agent.name, ...task(issue), status: clean(row.status, 32),
    startedAt: date(row.startedAt), createdAt: date(row.createdAt) };
}
function cursorFor(run) { return Buffer.from(`${run.createdAt}/${run.runId}`).toString('base64url'); }
function decodeCursor(before) {
  if (!before) return null;
  if (!/^[\w-]{1,100}$/.test(before)) return false;
  const [stamp, runId, unexpected] = Buffer.from(before, 'base64url').toString('utf8').split('/');
  const createdAt = date(stamp);
  if (unexpected !== undefined || createdAt !== stamp || !isUuid(runId)) return false;
  const cursor = { createdAt, runId };
  return cursorFor(cursor) === before ? cursor : false;
}

const parse = line => { try { return JSON.parse(line); } catch { return null; } };
const finalText = message => Array.isArray(message?.content)
  ? message.content.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
  : typeof message?.content === 'string' ? message.content : '';

// Paperclip has already applied its run-redaction rules to this API. Keep
// only final answer text, never shell/tool outputs, hidden prompts or raw logs.
export function readableTranscript(content) {
  const messages = [];
  let used = 0, clipped = false, pending = '';
  function add(source) {
    const text = transcriptText(source);
    if (!text) return;
    if (used + text.length > 96_000 || messages.length >= 100) { clipped = true; return; }
    clipped ||= source.length > 18_000;
    used += text.length;
    messages.push({ role: 'assistant', text });
  }
  function eventLine(line) {
    const event = parse(line);
    const message = event?.message;
    if (event?.type === 'message_end' && message?.role === 'assistant' && message.stopReason === 'stop'
      && !(Array.isArray(message.content) && message.content.some(block => block?.type === 'toolCall'))) add(finalText(message));
  }
  for (const line of content.split('\n')) {
    const record = parse(line);
    if (record?.stream !== 'stdout' || typeof record.chunk !== 'string') continue;
    const records = (pending + record.chunk).split('\n');
    pending = records.pop();
    for (const record of records) eventLine(record);
    if (pending.length > 128 * 1024 || pending.startsWith('[paperclip')) pending = '';
  }
  if (pending) eventLine(pending);
  return { messages, clipped };
}

export function createCompanyVisibility(read) {
  const issueList = async cookie => issued(await read(`${company}/issues`, cookie));
  const roster = async cookie => people(await read(`${company}/agents`, cookie));
  let recentHistory, validUntil = 0;
  let historyInFlight;
  async function loadHistory(cookie) {
    const [agents, records] = await Promise.all([roster(cookie), read(`${company}/heartbeat-runs?limit=${runLimit}&summary=true`, cookie)]);
    if (!Array.isArray(records)) throw new Error('Unexpected run history');
    const agentMap = new Map(agents.map(a => [a.id, a]));
    return { agents, agentMap, rows: records.filter(row => belongs(row) && agentMap.has(row.agentId)), historyLimited: records.length === runLimit };
  }
  async function history(cookie) {
    if (Date.now() < validUntil) return recentHistory;
    if (!historyInFlight) historyInFlight = loadHistory(cookie).then(result => {
      recentHistory = result;
      validUntil = Date.now() + 5000;
      return result;
    }).finally(() => { historyInFlight = undefined; });
    return historyInFlight;
  }
  return {
    async liveMetadata(cookie) {
      const [issues, ceo] = await Promise.all([issueList(cookie), ceoHome()]);
      return { issues, ceo };
    },
    async runs(cookie, before) {
      const cursor = decodeCursor(before);
      if (cursor === false) return null;
      const [{ agents, agentMap, rows, historyLimited }, issues] = await Promise.all([history(cookie), issueList(cookie)]);
      const byId = new Map(issues.map(issue => [issue.id, issue]));
      const runs = rows.map(row => runView(row, agentMap.get(row.agentId), byId.get(row.issueId))).filter(run => run.createdAt);
      runs.sort(compareRuns);
      const page = (cursor ? runs.filter(run => compareRuns(run, cursor) > 0) : runs).slice(0, pageSize + 1);
      let next = null;
      if (page.length > pageSize) {
        page.pop();
        next = cursorFor(page.at(-1));
      }
      const groups = new Map();
      for (const run of page) {
        let group = groups.get(run.agentId);
        if (!group) groups.set(run.agentId, group = { agentId: run.agentId, agentName: run.agentName, runs: [] });
        group.runs.push(run);
      }
      return { groups: agents.flatMap(agent => groups.has(agent.id) ? [groups.get(agent.id)] : []), next, historyLimited };
    },
    async transcript(cookie, id) {
      const row = await read(`/api/heartbeat-runs/${id}`, cookie, 404);
      if (!belongs(row) || row.id !== id || !isUuid(row.agentId)) return null;
      const [agent, issue] = await Promise.all([
        read(`/api/agents/${row.agentId}`, cookie, 404),
        isUuid(row.issueId) ? read(`/api/issues/${row.issueId}`, cookie, 404) : null,
      ]);
      if (!belongs(agent) || agent.id !== row.agentId) return null;
      const run = runView(row, { id: agent.id, name: clean(agent.name, 100) }, belongs(issue) && issueKey(issue.identifier) ? issue : null);
      if (/hermes/.test(agent.adapterType ?? '')) {
        // The adapter stores the final text separately; do not guess what in
        // Hermes's unstructured stdout is a tool banner, a secret or a reply.
        const result = row.resultJson?.result;
        const text = transcriptText(result);
        return { run, messages: text ? [{ role: 'assistant', text }] : [],
          available: Boolean(text), truncated: typeof result === 'string' && result.length > 18_000 };
      }
      if (!row.logBytes && !row.logStore) return { run, messages: [], available: false, truncated: false };
      const bytes = 256_000;
      const lookback = 2 * bytes;
      let offset = Math.max(0, (Number.isSafeInteger(row.logBytes) ? row.logBytes : 0) - lookback);
      let truncated = offset > 0, content = '';
      for (let page = 0; page < 3; page++) {
        const log = await read(`/api/heartbeat-runs/${id}/log?offset=${offset}&limitBytes=${bytes}&alignStartToRecord=true`, cookie, 404);
        if (log?.runId !== id || typeof log.content !== 'string') break;
        content += log.content;
        if (!Number.isSafeInteger(log.nextOffset) || log.nextOffset <= offset) break;
        offset = log.nextOffset;
        if (page === 2) truncated = true;
      }
      const { messages, clipped } = readableTranscript(content);
      return { run, messages, available: messages.length > 0, truncated: truncated || clipped };
    },
    async weekly(cookie, since, until) {
      const [agents, issues, goals, runs, sessions, note] = await Promise.all([
        roster(cookie), issueList(cookie), read(`${company}/goals`, cookie),
        read(`${company}/heartbeat-runs?limit=${runLimit}&summary=true`, cookie),
        fileJson('ceo-delegations.json'), fileJson('ceo-weekly.json'),
      ]);
      return buildWeeklyMeeting({ agents, issues, goals, runs, sessions, note, since, until });
    },
    async meeting(cookie) {
      const today = jerusalemDay.format(Date.now());
      const issues = await issueList(cookie);
      const candidates = issues.filter(issue => !issue.parentId && /^Weekly meeting \d{4}-\d{2}-\d{2}$/.test(issue.title ?? ''))
        .sort((a, b) => b.title.localeCompare(a.title) || String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 4);
      let parent;
      for (const candidate of candidates) {
        const row = await read(`/api/issues/${candidate.id}`, cookie, 404);
        if (belongs(row) && row.id === candidate.id && row.title === candidate.title
          && row.description?.startsWith('[CEO weekly meeting]')) {
          parent = { ...row, identifier: candidate.identifier };
          break;
        }
      }
      if (!parent) return { today, meeting: null };
      const comments = async id => {
        const rows = await read(`/api/issues/${id}/comments?order=desc&limit=60`, cookie);
        if (!Array.isArray(rows)) throw new Error('Unexpected meeting comments');
        return rows.filter(row => belongs(row) && row.issueId === id && !row.deletedAt).reverse();
      };
      const isCeo = row => row.authorAgentId === ceo
        || (!row.authorAgentId && typeof parent.createdByUserId === 'string' && row.authorUserId === parent.createdByUserId);
      const entry = (row, who, kind, marker = '') => {
        const text = transcriptText(marker ? row.body?.slice(marker.length) : row.body);
        const at = date(row.createdAt);
        return text && at ? { id: row.id, who, kind, text: text.slice(0, 7000), at } : null;
      };
      const [main, reports] = await Promise.all([
        comments(parent.id),
        Promise.all(departments.map(async ([agentId, name]) => {
          const child = issues.find(row => row.parentId === parent.id && row.assigneeAgentId === agentId
            && row.title === `Weekly meeting report · ${name}`);
          const entries = child ? (await comments(child.id)).flatMap(row => {
            let projected;
            if (row.authorAgentId === agentId) projected = entry(row, name, 'report');
            if (isCeo(row)) {
              for (const [marker, kind] of [
                ['[Weekly meeting follow-up]', 'followup'], ['[Weekly meeting recorded report]', 'recorded'],
                ['[Weekly meeting unavailable]', 'unavailable'],
              ]) {
                if (row.body?.startsWith(marker)) { projected = entry(row, 'CEO', kind, marker); break; }
              }
            }
            return projected ? [projected] : [];
          }).slice(-18) : [];
          const reported = entries.some(row => row.kind === 'report' || row.kind === 'recorded');
          return { name, issueKey: child?.identifier ?? null, entries, status: reported ? 'reported'
            : entries.some(row => row.kind === 'unavailable') || child?.status === 'blocked' ? 'unavailable' : 'waiting' };
        })),
      ]);
      const lastSummary = main.findLast(row => isCeo(row) && row.body?.startsWith('[Weekly meeting summary]'));
      const summary = lastSummary ? entry(lastSummary, 'CEO', 'summary', '[Weekly meeting summary]') : null;
      return { today, meeting: { title: parent.title, issueKey: parent.identifier, day: parent.title.slice(-10), reports, summary } };
    },
  };
}

export { task as companyTask };

export function meetingPeriod(since, until, now = Date.now()) {
  return Number.isSafeInteger(since) && Number.isSafeInteger(until) && since >= 0 && until > since
    && until <= now + 60_000 && until - since <= reportAge;
}

export function buildWeeklyMeeting({ agents, issues, goals, runs, sessions, note, since, until }) {
  if (!Array.isArray(goals) || !Array.isArray(runs)) throw new Error('Unexpected weekly evidence');
  const period = value => { const time = Date.parse(value); return time >= since && time <= until; };
  const taskByKey = new Map(issues.map(issue => [issue.identifier, issue]));
  const board = goals.filter(goal => belongs(goal) && goal.parentId === mission && goalNumbers.has(goal.id));
  const runCounts = new Map();
  for (const run of runs) if (belongs(run) && period(run.finishedAt)) {
    let counts = runCounts.get(run.agentId);
    if (!counts) runCounts.set(run.agentId, counts = { finished: 0, succeeded: 0 });
    counts.finished++;
    if (run.status === 'succeeded') counts.succeeded++;
  }
  const delegated = Array.isArray(sessions) ? sessions.slice(-200).flatMap(session => {
    if (!sessionId(session?.sessionId) || !issueKey(session.issueKey)) return [];
    const source = taskByKey.get(session.issueKey);
    if (!source) return [];
    const state = ['working', 'done', 'blocked', 'idle'].includes(session.status) ? session.status : 'idle';
    if (state !== 'working' && !period(session.updatedAt ?? session.createdAt)) return [];
    const label = taskLabel(task(source));
    return [{ source: 'Company', name: clean(session.title, 120) || `Engineering · ${session.issueKey}`, state,
      done: state === 'done' ? [label] : [], doing: state === 'working' ? [label] : [], blocked: state === 'blocked' ? [label] : [],
      goals: [`${task(source).goalNumber ? `Goal ${task(source).goalNumber}` : 'No goal linked'} · task ${state}`] }];
  }) : [];
  const status = issue => issue.status === 'done' && period(issue.completedAt) ? 'done' : issue.status === 'blocked' ? 'blocked'
    : ['in_progress', 'in_review'].includes(issue.status) ? 'doing' : null;
  const totals = { done: 0, doing: 0, blocked: 0, unlinked: 0 };
  for (const issue of issues) {
    const key = status(issue);
    if (key) { totals[key]++; if (!goalNumber(issue)) totals.unlinked++; }
  }
  const turns = agents.map(agent => {
    const own = issues.filter(issue => issue.assigneeAgentId === agent.id);
    const rows = { done: [], doing: [], blocked: [] };
    for (const issue of own) { const key = status(issue); if (key) rows[key].push(taskLabel(task(issue))); }
    const goals = board.flatMap(goal => {
      const related = own.filter(issue => issue.goalId === goal.id);
      if (!related.length && goal.ownerAgentId !== agent.id) return [];
      const n = key => related.filter(issue => status(issue) === key).length;
      return [`Goal ${goalNumbers.get(goal.id)} · ${clean(goal.title, 125)} — ${n('done')} done, ${n('doing')} doing, ${n('blocked')} blocked`];
    });
    const observed = runCounts.get(agent.id) ?? { finished: 0, succeeded: 0 };
    return { source: 'Company', name: agent.name, state: agent.status,
      blocked: rows.blocked.slice(0, 8), done: rows.done.slice(0, 8), doing: rows.doing.slice(0, 8),
      counts: Object.fromEntries(Object.entries(rows).map(([key, values]) => [key, values.length])),
      goals, runLine: `${observed.succeeded} of ${observed.finished} recorded runs succeeded in this period.`, ceo: agent.id === ceo,
      engineering: agent.id === engineering };
  }).sort((a, b) => Number(a.ceo) - Number(b.ceo) || Number(b.blocked.length > 0) - Number(a.blocked.length > 0) || a.name.localeCompare(b.name));
  const index = turns.findIndex(turn => turn.engineering);
  turns.splice(index < 0 ? turns.length : index + 1, 0, ...delegated);
  const at = date(note?.at), text = transcriptText(note?.text?.slice?.(0, 9000));
  return { turns, summary: { ...totals, goals: board.length, delegated: delegated.length,
    ceoNote: at && text && period(at) ? { at, text } : null }, evidence: { paperclip: true, delegated: Array.isArray(sessions), runHistoryLimited: runs.length === runLimit } };
}

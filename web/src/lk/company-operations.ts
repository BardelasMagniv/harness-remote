import { PAPERCLIP_ORIGIN } from './unified'
import { normalizeServerHost } from '../serverConfig'

export type CompanyRun = {
  runId: string; agentId: string; agentName: string; issueKey?: string; title?: string; goalNumber?: number
  startedAt?: number; createdAt?: number; status: string; step?: string
}
type CompanyTask = { issueKey: string; issueTitle: string; goalNumber?: number }
type CeoAlert = { id: string; at: number; text: string }
export type CompanyLive = {
  runs: CompanyRun[]
  agents: { id: string; name: string; status: string }[]
  tasks: CompanyTask[]
  ceo: { sessionId: string | null; alerts: CeoAlert[] }
}
type CompanyRunGroup = { agentId: string; agentName: string; runs: CompanyRun[] }
type CompanyRunsPage = { groups: CompanyRunGroup[]; next: string | null; historyLimited: boolean }
type RunMessage = { role: 'assistant' | 'user' | 'system'; text: string }
type CompanyRunTranscript = { run: CompanyRun; messages: RunMessage[]; available: boolean; truncated: boolean }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

export function companyRunId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

function nonempty(value: unknown, limit = 512): string | undefined {
  return typeof value === 'string' && value.length <= limit ? value.trim() || undefined : undefined
}

function timestamp(value: unknown): number | undefined {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) && at > 0 && at <= 8.64e15 ? at : undefined
}

function goalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseRun(run: unknown): CompanyRun | null {
  if (!record(run) || !resourceId(run.runId) || !resourceId(run.agentId)) return null
  const agentName = nonempty(run.agentName), status = nonempty(run.status, 32)
  if (!agentName || !status) return null
  return {
    runId: run.runId, agentId: run.agentId, agentName, status,
    issueKey: nonempty(run.issueKey, 80), title: nonempty(run.issueTitle), goalNumber: goalNumber(run.goalNumber),
    startedAt: timestamp(run.startedAt), createdAt: timestamp(run.createdAt), step: nonempty(run.summary)
  }
}

export function parseCompanyLive(value: unknown): CompanyLive | null {
  if (!record(value)) return null
  if (!Array.isArray(value.runs) || !Array.isArray(value.agents)) return null
  const ceo = record(value.ceo) ? value.ceo : {}
  const alerts = new Map<string, CeoAlert>()
  if (Array.isArray(ceo.alerts)) for (const alert of ceo.alerts) {
    if (!record(alert)) continue
    const id = nonempty(alert.id, 256), at = timestamp(alert.at), text = nonempty(alert.text, 8_192)
    if (id && at && text) alerts.set(id, { id, at, text })
  }
  return {
    runs: value.runs.map(parseRun).filter((run) => run !== null),
    agents: value.agents.flatMap((agent) => {
      if (!record(agent) || !resourceId(agent.id)) return []
      const name = nonempty(agent.name), status = nonempty(agent.status, 32)
      return name && status ? [{ id: agent.id, name, status }] : []
    }),
    tasks: Array.isArray(value.tasks) ? value.tasks.flatMap((task): CompanyTask[] => {
      if (!record(task) || typeof task.issueKey !== 'string' || !/^LEA-\d+$/i.test(task.issueKey)) return []
      const issueTitle = nonempty(task.issueTitle)
      return issueTitle ? [{ issueKey: task.issueKey.toUpperCase(), issueTitle, goalNumber: goalNumber(task.goalNumber) }] : []
    }) : [],
    ceo: { sessionId: resourceId(ceo.sessionId) ? ceo.sessionId : null, alerts: [...alerts.values()].sort((a, b) => b.at - a.at) }
  }
}

export function nativeCompanyTask(title: string, tasks?: readonly CompanyTask[]): (CompanyTask & { department: string }) | null {
  const match = /^([^·\r\n]+?)\s*·\s*(LEA-\d+)\s*·\s*(.+)$/i.exec(title)
  if (!match) return null
  const department = match[1].trim(), issueKey = match[2].toUpperCase(), issueTitle = match[3].trim()
  if (!department || !issueTitle) return null
  return { department, ...(tasks?.find((task) => task.issueKey === issueKey) ?? { issueKey, issueTitle }) }
}

export function companyRunTitle(run: CompanyRun): string {
  return [run.issueKey, run.title ?? (run.issueKey ? 'Task title unavailable' : run.agentName),
    run.goalNumber === undefined ? undefined : `Goal ${run.goalNumber}`].filter(Boolean).join(' · ')
}

export function isCompanyCeo({ agentRef, name, role, title }: { agentRef: string; name?: string; role?: string; title?: string }): boolean {
  return [agentRef, name, role].some((value) => value?.trim().toLowerCase() === 'ceo')
    || title?.trim().toLowerCase() === 'chat with ceo'
}

export function isPrimaryCeoBridge({ host, port }: { host: string; port: number }): boolean {
  if (port !== 4900) return false
  const normalized = normalizeServerHost(host)?.replace(/^https?:\/\//, '')
  return normalized === 'ax42' || normalized === 'ax42.tail833b45.ts.net' || normalized === '100.113.127.95'
}

function runTime(run: CompanyRun): number { return run.createdAt ?? run.startedAt ?? 0 }

export function parseCompanyRunsPage(value: unknown): CompanyRunsPage | null {
  if (!record(value) || !Array.isArray(value.groups)
    || (value.next !== null && (typeof value.next !== 'string' || !value.next || value.next.length > 4_096))) return null
  const groups = value.groups.flatMap((group): CompanyRunGroup[] => {
    if (!record(group) || !resourceId(group.agentId) || !Array.isArray(group.runs)) return []
    const agentName = nonempty(group.agentName)
    if (!agentName) return []
    const runs = group.runs.map(parseRun).filter((run): run is CompanyRun => run !== null && companyRunId(run.runId) && run.agentId === group.agentId)
    return runs.length ? [{ agentId: group.agentId, agentName, runs }] : []
  })
  return { groups, next: value.next, historyLimited: value.historyLimited === true }
}

export function mergeCompanyRunGroups(previous: readonly CompanyRunGroup[], page: readonly CompanyRunGroup[]): CompanyRunGroup[] {
  const groups = new Map<string, CompanyRunGroup>()
  const seen = new Set<string>()
  for (const source of [previous, page]) for (const group of source) {
    let merged = groups.get(group.agentId)
    for (const run of group.runs) {
      if (seen.has(run.runId)) continue
      seen.add(run.runId)
      if (!merged) {
        merged = { agentId: group.agentId, agentName: group.agentName, runs: [] }
        groups.set(group.agentId, merged)
      }
      merged.runs.push(run)
    }
  }
  for (const { runs } of groups.values()) runs.sort((a, b) => runTime(b) - runTime(a) || b.runId.localeCompare(a.runId))
  return [...groups.values()].sort((a, b) => runTime(b.runs[0]) - runTime(a.runs[0]) || a.agentName.localeCompare(b.agentName))
}

async function readCompanyRunJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${PAPERCLIP_ORIGIN}${path}`, {
    method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)])
  })
  if (!response.ok) throw new Error('Paperclip runs unavailable')
  return response.json()
}

export async function readCompanyRuns(before: string | undefined, signal: AbortSignal): Promise<CompanyRunsPage> {
  const page = parseCompanyRunsPage(await readCompanyRunJson(before === undefined ? '/lk/runs' : `/lk/runs?${new URLSearchParams({ before })}`, signal))
  if (!page) throw new Error('Paperclip runs unavailable')
  return page
}

export async function readCompanyRunTranscript(runId: string, signal: AbortSignal): Promise<CompanyRunTranscript> {
  if (!companyRunId(runId)) throw new Error('Invalid Paperclip run')
  const value = await readCompanyRunJson(`/lk/runs/${runId}/transcript`, signal)
  const run = record(value) ? parseRun(value.run) : null
  if (!record(value) || !run || run.runId !== runId || !Array.isArray(value.messages)
    || typeof value.available !== 'boolean' || typeof value.truncated !== 'boolean') throw new Error('Paperclip transcript unavailable')
  const messages = value.available ? value.messages.flatMap((message): RunMessage[] => {
    if (!record(message) || typeof message.text !== 'string') return []
    const { role, text } = message
    return role === 'user' || role === 'assistant' || role === 'system' ? [{ role, text }] : []
  }) : []
  return { run, messages, available: value.available, truncated: value.truncated }
}

export async function readCompanyLive(signal: AbortSignal): Promise<CompanyLive | null> {
  const response = await fetch(`${PAPERCLIP_ORIGIN}/lk/live`, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal })
  if (response.status === 404) return null
  if (!response.ok) throw new Error('Company live runs unavailable')
  return parseCompanyLive(await response.json())
}

/** Only three exact mutations are supported by the private Company gate, never a generic proxy. */
export async function actOnCompanyResource(id: string, action: 'approve' | 'reject' | 'cancel'): Promise<void> {
  if (!resourceId(id)) throw new Error('Invalid Company item')
  const path = action === 'cancel' ? `runs/${id}/cancel` : `approvals/${id}/${action}`
  const response = await fetch(`${PAPERCLIP_ORIGIN}/lk/${path}`, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/json', 'X-LK-Action': '1' }, body: '{}'
  })
  if (!response.ok) throw new Error(response.status === 404 ? 'This action is no longer available. Open it in Company.'
    : response.status === 409 ? 'This item changed. Check its current status before trying again.' : 'Company did not confirm this action.')
  const confirmed: unknown = await response.json().catch(() => null)
  if (!confirmed || typeof confirmed !== 'object' || !('ok' in confirmed) || confirmed.ok !== true) throw new Error('Company did not confirm this action.')
}

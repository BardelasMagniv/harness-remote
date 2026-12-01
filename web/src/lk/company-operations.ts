import { PAPERCLIP_ORIGIN } from './unified'

export type CompanyRun = { runId: string; agentId: string; agentName: string; issueKey?: string; title?: string; startedAt?: number; status: string; step?: string }
export type CompanyLive = { runs: CompanyRun[]; agents: { id: string; name: string; status: string }[] }

function resourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

function nonempty(value: unknown, limit = 512): string | undefined {
  return typeof value === 'string' && value.length <= limit ? value.trim() || undefined : undefined
}

export function parseCompanyLive(input: unknown): CompanyLive | null {
  if (!input || typeof input !== 'object') return null
  const value = input as Record<string, unknown>
  if (!Array.isArray(value.runs) || !Array.isArray(value.agents)) return null
  return {
    runs: value.runs.flatMap((run) => {
      if (!run || !resourceId(run.runId) || !resourceId(run.agentId)) return []
      const agentName = nonempty(run.agentName), status = nonempty(run.status, 32)
      if (!agentName || !status) return []
      const startedAt = typeof run.startedAt === 'number' ? run.startedAt : typeof run.startedAt === 'string' ? Date.parse(run.startedAt) : NaN
      return [{ runId: run.runId, agentId: run.agentId, agentName, status,
        issueKey: nonempty(run.issueKey, 80), title: nonempty(run.issueTitle), step: nonempty(run.summary),
        startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : undefined }]
    }),
    agents: value.agents.flatMap((agent) => {
      if (!agent || !resourceId(agent.id)) return []
      const name = nonempty(agent.name), status = nonempty(agent.status, 32)
      return name && status ? [{ id: agent.id, name, status }] : []
    })
  }
}

export async function readCompanyLive(signal: AbortSignal): Promise<CompanyLive | null> {
  const response = await fetch(`${PAPERCLIP_ORIGIN}/lk/live`, { credentials: 'omit', cache: 'no-store', signal })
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

import { useEffect, useState } from 'react'
import { AgentIcon, AlertIcon, CommandIcon, FolderIcon, PinIcon, PuzzleIcon, RefreshIcon, ServerIcon, SettingsIcon, ShieldIcon, SparkIcon, StopCircleIcon, TaskListIcon } from '../Icons'
import { sendNativeSessionPrompt } from '../native-session-prompt'
import { stopNativeSession } from '../native-session-stop'
import { api } from '../api'
import { LkSheet } from './chat-shell'
import { homeActivity, type HomeAttention, type HomeChat, type HomeMachine, recentHomeChats } from './home-data'
import { useHomeSnapshot } from './use-home-snapshot'
import { actOnCompanyResource, companyRunTitle, isCompanyCeo, nativeCompanyTask, type CompanyRun } from './company-operations'
import type { LkCeoAction } from './chat-list-view'
import type { BoardInboxItem, CompanySummary } from './unified'

export type LkHomeData = { loading: boolean; machines: HomeMachine[]; pinned: HomeChat[]; chats: HomeChat[]; setComposerSlot: (element: HTMLDivElement | null) => void }

export const LK_COMPANY_AREAS = [
  ['Overview', 'dashboard', 'Company status at a glance', AgentIcon],
  ['Goals', 'goals', 'What the company is working toward', SparkIcon],
  ['Projects', 'projects', 'Active initiatives and their work', FolderIcon],
  ['Routines', 'routines', 'Scheduled agent jobs', CommandIcon],
  ['Approvals', 'approvals', 'Decisions the agents need from you', ShieldIcon],
  ['Costs & budgets', 'activity/costs', 'Usage and spending limits', TaskListIcon],
  ['Activity', 'activity', 'Recent agent and company events', RefreshIcon],
  ['Skills', 'skills/studio', 'What your agents know how to do', PuzzleIcon],
  ['Apps', 'apps', 'Connected tools and integrations', ServerIcon],
  ['Company settings', 'company/settings', 'Manage your company preferences', SettingsIcon]
] as const

const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
const precision = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const quotas = [['anthropic', 'Claude'], ['codex', 'Codex']] as const
const windows = [['fiveHour', '5-hour'], ['weekly', 'Weekly']] as const
const outcomeLabels = { finished: '✓ Finished', stopped: '⏸ Stopped', error: '⚠ Error' }
const alertDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

type Action = { key: string; title: string; label: 'Stop' | 'Approve' | 'Reject'; scope?: 'company'; token?: string; run: () => Promise<void> }
function elapsed(start: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

export function LkHomeDashboard({ home, summary, state, ceo, onSettings, onTeam, onApprovalDetails, onOpenAgent, onOpenRun }: {
  home: LkHomeData
  summary: CompanySummary | null
  state: 'loading' | 'ready' | 'offline'
  ceo: LkCeoAction
  onSettings: () => void
  onTeam: () => void
  onApprovalDetails: (item: BoardInboxItem) => void
  onOpenAgent: (agentRef: string) => void
  onOpenRun: (run: CompanyRun) => void
}) {
  const recent = recentHomeChats(home.chats)
  const running = home.chats.filter((chat) => chat.working)
  const displayed = [...running, ...recent.filter((chat) => !chat.working)]
  const { stats, activity, usage, company } = useHomeSnapshot(home.machines, displayed)
  const questions = new Map<string, HomeAttention & { chat: HomeChat }>()
  for (const chat of home.chats) for (const item of chat.attention ?? []) {
    const key = `${chat.key}:${item.key}`
    // Shared OMP accounts can report the same request; use the preferred route first.
    if (!questions.has(key)) questions.set(key, { ...item, chat })
  }
  const board = summary?.inbox.items?.filter((item) => item.kind === 'approval') ?? []
  const workingRuns = company?.runs.filter(({ status }) => status === 'running') ?? []
  const activeCompanyAgentIds = new Set(workingRuns.map(({agentId}) => agentId))
  const workingAgents = summary?.agents.filter((agent) => agent.status === 'running' && !activeCompanyAgentIds.has(agent.id)
    && !isCompanyCeo({ agentRef: agent.chatRef, name: agent.name, role: agent.role })) ?? []
  const alerts = company?.ceo.alerts ?? []
  const hasWorking = running.length + workingRuns.length + workingAgents.length > 0
  const [now, setNow] = useState(Date.now)
  const [confirmation, setConfirmation] = useState<Action | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState<{ key: string; detail: string } | null>(null)
  const [resolved, setResolved] = useState<ReadonlySet<string>>(() => new Set())
  const [unverifiedApprovals, setUnverifiedApprovals] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (!hasWorking) return
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 1000)
    return () => window.clearInterval(timer)
  }, [hasWorking])
  const unresolved = [...questions.values()].filter(({ key, chat }) => !resolved.has(`${chat.key}:${key}`))
  const approvals = board.filter((item) => !resolved.has(`company:${item.id}`))
  const hasAttention = unresolved.length + approvals.length > 0 || (summary?.approvals.pending ?? 0) > board.length

  const confirmationCurrent = confirmation
    ? confirmation.label !== 'Stop'
      ? Boolean(company && state === 'ready' && approvals.some((item) => `company:${item.id}` === confirmation.key && item.status === 'pending'))
      : confirmation.scope === 'company'
        ? workingRuns.some(({runId}) => `run:${runId}` === confirmation.key)
        : running.some(({key}) => key === confirmation.key) && activity[confirmation.key]?.operationToken === confirmation.token
    : false

  async function perform(key: string, run: () => Promise<void>, complete?: boolean, isApproval = false) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      await run()
      if (complete) setResolved((previous) => new Set(previous).add(key))
      setConfirmation(null)
    } catch (reason) {
      setError({ key, detail: reason instanceof Error ? reason.message : String(reason) })
      if (isApproval) {
        setUnverifiedApprovals((previous) => new Set(previous).add(key))
        setConfirmation(null)
      }
    } finally { setBusy('') }
  }

  return <main className="lk-home" aria-label="Home">
    <header className="lk-section-header lk-home-header"><h1>Home</h1><button type="button" className="lk-icon" onClick={onSettings} aria-label="App settings" title="App settings"><SettingsIcon size={20} /></button></header>
    <div className="lk-home-scroll lk-ops-home">
      <div ref={home.setComposerSlot} className="lk-ops-composer-slot" />
      {error && !confirmation ? <p className="lk-inline-error" role="alert">{error.detail}</p> : null}
      <div className="lk-ops-columns">
        <div className="lk-ops-column">
          {hasAttention ? <section className="lk-ops-panel lk-ops-needs" aria-label="Needs you"><h2><AlertIcon size={17} /> Needs you</h2>
            <div className="lk-ops-stack">{unresolved.map(({ key, kind, title, detail, decide, chat }) => {
              const identity = `${chat.key}:${key}`
              return <article className="lk-ops-need" key={identity}>
                <small><bdi>{chat.title}</bdi> · {kind === 'question' ? 'Question' : 'Permission'}</small><strong><bdi>{title}</bdi></strong>{detail ? <p><bdi>{detail}</bdi></p> : null}
                <div className="lk-ops-actions">{kind === 'permission' && decide ? <>
                  <button type="button" className="lk-secondary" disabled={Boolean(busy) || chat.disabled} onClick={() => void perform(identity, () => decide('reject'), true)}>Deny</button>
                  <button type="button" className="lk-primary" disabled={Boolean(busy) || chat.disabled} onClick={() => void perform(identity, () => decide('once'), true)}>Allow once</button>
                </> : <button type="button" className="lk-primary" disabled={chat.disabled} onClick={chat.open}>Answer</button>}</div>
              </article>
            })}{approvals.map((item) => {
              const key = `company:${item.id}`
              const canDecide = Boolean(company && item.status === 'pending' && !unverifiedApprovals.has(key))
              return <article className="lk-ops-need" key={item.id}>
              <small>Company approval</small><strong><bdi>{item.title}</bdi></strong>{item.subtitle ? <p><bdi>{item.subtitle}</bdi></p> : null}
              <div className="lk-ops-actions"><button type="button" className="lk-secondary" onClick={() => onApprovalDetails(item)}>{canDecide ? 'Details' : 'Open in Company'}</button>
                {canDecide ? <><button type="button" className="lk-secondary" disabled={Boolean(busy) || state !== 'ready'} onClick={() => setConfirmation({ key, title: item.title, label: 'Reject', scope: 'company', run: () => actOnCompanyResource(item.id, 'reject') })}>Reject</button>
                <button type="button" className="lk-primary" disabled={Boolean(busy) || state !== 'ready'} onClick={() => setConfirmation({ key, title: item.title, label: 'Approve', scope: 'company', run: () => actOnCompanyResource(item.id, 'approve') })}>Approve</button></> : null}
              </div>
            </article>})}{(summary?.approvals.pending ?? 0) > board.length ? <p className="lk-ops-hint">More company approvals are available in Team → Approvals.</p> : null}</div>
          </section> : null}
          {alerts.length ? <section className="lk-ops-panel lk-ops-needs" aria-label="CEO alerts"><h2><AlertIcon size={17} /> CEO alerts</h2>
            <div className="lk-ops-stack">{alerts.map((alert) => <article className="lk-ops-need" key={alert.id}>
              <small><time dateTime={new Date(alert.at).toISOString()}>{alertDate.format(alert.at)}</time></small>
              <p className="lk-run-text" dir="auto">{alert.text}</p>
            </article>)}</div>
          </section> : null}
          <section className="lk-ops-panel" aria-label="Working now"><h2><CommandIcon size={17} /> Working now</h2>
            {!hasWorking && (home.loading || company === undefined) ? <div className="lk-ops-skeleton" role="status" aria-label="Loading running chats" /> : null}
            {!hasWorking && !home.loading && company !== undefined ? <p className="lk-ops-hint">{company === null ? 'No active chats found.' : 'No agents are working. Ask an agent to start.'}</p> : null}
            <div className="lk-ops-stack">{running.map((chat) => {
              const observed = activity[chat.key]
              const target = chat.target
              const token = observed?.operationToken
              const task = target?.backend === 'omp' ? nativeCompanyTask(chat.title, company?.tasks) : null
              const context = task ? [task.department, task.issueKey, task.goalNumber === undefined ? 'Goal not reported' : `Goal ${task.goalNumber}`, chat.subtitle].filter(Boolean).join(' · ') : chat.subtitle
              return <article className="lk-ops-work" key={chat.key}>
                <button type="button" className="lk-ops-open" disabled={chat.disabled} onClick={chat.open}><strong><bdi>{task?.issueTitle ?? chat.title}</bdi></strong><small><bdi>{context}</bdi></small><p><bdi>{observed?.step || (observed === undefined ? 'Checking current step…' : 'Working · no step reported')}</bdi></p></button>
                <div className="lk-ops-work-meta">{observed?.startedAt ? <time dir="ltr">{elapsed(observed.startedAt, now)}</time> : null}
                  {target?.canStop ? <button type="button" className="lk-icon lk-ops-stop" disabled={chat.disabled || !token} aria-label={`Stop ${chat.title}`} onClick={() => { if (token) setConfirmation({ key: chat.key, title: chat.title, label: 'Stop', token, run: async () => {
                    const latest = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, true, true)
                    if (homeActivity(latest.messages, true).operationToken !== token) throw new Error('This chat has moved to another turn. Reopen it to check its status.')
                    const stopped = await stopNativeSession(target, token)
                    if (stopped.status !== 'accepted') throw new Error('Stop delivery is not confirmed. You can retry this same request.')
                  } }) }}><StopCircleIcon size={19} /></button> : null}
                </div>
              </article>
            })}{workingRuns.map((run) => {
              const title = companyRunTitle(run)
              return <article className="lk-ops-work" key={`run:${run.runId}`}>
                <button type="button" className="lk-ops-open" onClick={() => onOpenRun(run)}>
                  <strong><bdi>{title}</bdi></strong><small><bdi>{run.agentName} · Paperclip{run.goalNumber === undefined ? ' · Goal not reported' : ''}</bdi></small><p><bdi>{run.step || 'Working · no step reported'}</bdi></p></button>
                <div className="lk-ops-work-meta">{run.startedAt ? <time dir="ltr">{elapsed(run.startedAt, now)}</time> : null}
                  <button type="button" className="lk-icon lk-ops-stop" aria-label={`Stop ${title}`} onClick={() => setConfirmation({key:`run:${run.runId}`,title,label:'Stop',scope:'company',run:()=>actOnCompanyResource(run.runId,'cancel')})}><StopCircleIcon size={19} /></button>
                </div>
              </article>
            })}{workingAgents.map((agent) => <article className="lk-ops-work" key={`company:${agent.id}`}>
              <button type="button" className="lk-ops-open" onClick={() => onOpenAgent(agent.chatRef)}><strong>{agent.name}</strong><small>Company · {agent.role}</small><p>{company === undefined ? 'Checking current step…' : 'Working · no step reported'}</p></button>
              <div className="lk-ops-work-meta">
                {!company ? <button type="button" className="lk-secondary" onClick={onTeam}>Open in Company</button> : null}
              </div>
            </article>)}</div>
            {state === 'offline' ? <p className="lk-ops-hint">Company status offline{summary ? ' · last update shown' : ''}.</p>
              : company === null ? <p className="lk-ops-hint">Paperclip run status unavailable.</p> : null}
          </section>
          <section className="lk-ops-panel lk-ops-recent-panel" aria-label="Recent chats"><h2><RefreshIcon size={17} /> Recent</h2>
            {!recent.length ? <p className="lk-ops-hint">{home.loading ? 'Loading recent chats…' : 'Chats will appear here after you use them.'}</p> : null}
            <div className="lk-ops-stack">{recent.map((chat) => {
              const outcome = chat.failed ? 'error' : activity[chat.key]?.outcome
              const target = chat.target
              return <article className="lk-ops-recent" key={chat.key}>
                <button type="button" className="lk-ops-open" disabled={chat.disabled} onClick={chat.open}><strong><bdi>{chat.title}</bdi></strong><small><bdi>{chat.subtitle}</bdi></small></button>
                {outcome ? <span className="lk-ops-outcome" data-outcome={outcome}>{outcomeLabels[outcome]}</span> : null}
                {outcome === 'stopped' && target ? <button type="button" className="lk-secondary" disabled={chat.disabled || Boolean(busy)} onClick={() => void perform(chat.key, async () => {
                  const sent = await sendNativeSessionPrompt(target, 'continue')
                  chat.open()
                  if (sent.status !== 'accepted') throw new Error('Continue is not yet confirmed.')
                })}>Continue</button> : null}
              </article>
            })}</div>
          </section>
        </div>
        <div className="lk-ops-column lk-ops-side">
          <section className="lk-ops-panel" aria-label="Machines and limits"><h2><ServerIcon size={17} /> Machines &amp; limits</h2>
            {!home.machines.length ? <p className="lk-ops-hint">{home.loading ? 'Checking machines…' : 'Pair a machine in Settings to see its health.'}</p> : null}
            <div className="lk-ops-stack">{home.machines.map((machine) => {
              const values = machine.state === 'online' ? stats[machine.key] : undefined
              const disk = values?.diskFreeGb
              return <article className="lk-ops-machine" key={machine.key} data-state={machine.state}>
                <header><i aria-hidden="true" /><strong>{machine.name}</strong><small>{machine.state === 'online' ? 'Online' : machine.state === 'offline' ? 'Offline' : 'Checking…'}</small></header>
                {values ? <dl><div><dt>CPU</dt><dd>{percent.format(values.cpuPct)}%</dd></div><div><dt>RAM</dt><dd dir="ltr">{precision.format(values.memUsedGb)} / {precision.format(values.memTotalGb)} GB</dd></div><div><dt>Disk free</dt><dd data-low={typeof disk === 'number' && disk < 20 || undefined}>{typeof disk === 'number' ? `${precision.format(disk)} GB` : 'Unavailable'}</dd></div></dl>
                  : machine.state === 'online' ? values === null ? <p className="lk-ops-hint">Stats unavailable from this bridge.</p> : <div className="lk-ops-skeleton" role="status" aria-label="Checking machine stats" /> : null}
              </article>
            })}
            <article className="lk-ops-usage"><h3>Subscription limits</h3>
              {usage?.providers ? quotas.map(([key, label]) => <div className="lk-ops-quota" key={key}><strong>{label}</strong>{windows.map(([field, labelWindow]) => {
                const left = usage.providers?.[key]?.[field]
                return <div className="lk-ops-meter" key={field}><label>{labelWindow}</label>{typeof left === 'number' ? <><progress value={left} max={100} aria-label={`${label} ${labelWindow} remaining`} /><small>{percent.format(left)}% left</small></> : <small>Unavailable</small>}</div>
              })}</div>) : usage === undefined ? <div className="lk-ops-skeleton" role="status" aria-label="Checking subscription limits" /> : <p className="lk-ops-hint">No connected bridge reports subscription limits.</p>}
            </article></div>
          </section>
          <section className="lk-ops-panel" aria-label="Pinned chats"><h2><PinIcon size={17} pinned /> Pinned</h2>
            <div className="lk-ops-pin-list">
              <button type="button" className="lk-secondary" disabled={ceo.opening} onClick={ceo.open}><PinIcon pinned size={14} /><span>{ceo.opening ? 'Opening CEO…' : 'Chat with CEO'}</span></button>
              {home.pinned.map((chat) => <button type="button" key={chat.key} className="lk-secondary" disabled={chat.disabled} onClick={chat.open} title={chat.subtitle}><PinIcon pinned size={14} /><span>{chat.title}</span></button>)}
            </div>
            {ceo.error ? <p className="lk-inline-error" role="alert">{ceo.error}</p> : null}
          </section>
        </div>
      </div>
      <button type="button" className="lk-ops-company" onClick={onTeam}><AgentIcon size={17} /><span>{summary ? `Company: ${company?.agents.length ?? summary.agents.length} agents${summary.spend ? ` · ${currency.format(summary.spend.monthCents / 100)} this month` : ''}` : state === 'loading' ? 'Company · checking' : 'Company · offline'}</span><span aria-hidden="true">›</span></button>
    </div>
    {confirmation ? <LkSheet title={confirmation.label === 'Stop' ? 'Stop this run?' : `${confirmation.label} this approval?`} busy={Boolean(busy)} onClose={() => setConfirmation(null)}><p>
      {confirmation.label === 'Stop' ? `${confirmation.title} will stop its current work. Its chat history is kept.` : confirmation.title}
    </p>
      {!confirmationCurrent ? <p role="status">This item is no longer current. Open its chat or Company details to check its status.</p> : null}
      {error?.key === confirmation.key ? <p role="alert" className="lk-inline-error">{error.detail}</p> : null}
      <div className="lk-ops-actions"><button type="button" className="lk-secondary" disabled={Boolean(busy)} onClick={() => setConfirmation(null)}>Cancel</button>
        <button type="button" className="lk-primary" disabled={Boolean(busy) || !confirmationCurrent} onClick={() => {
          const isApproval = confirmation.label !== 'Stop'
          void perform(confirmation.key, confirmation.run, isApproval, isApproval)
        }}>{confirmation.label}</button>
      </div>
    </LkSheet> : null}
  </main>
}

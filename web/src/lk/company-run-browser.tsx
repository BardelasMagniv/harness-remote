import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChatIcon } from '../Icons'
import { companyRunTitle, mergeCompanyRunGroups, readCompanyRuns, readCompanyRunTranscript, type CompanyRun } from './company-operations'

export type CompanyRunView = { run?: CompanyRun; direct?: true }

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const roles = { assistant: 'Agent', user: 'User', system: 'System' }

function RunTime({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{date.format(at)}</time>
}

function Transcript({ selected }: { selected: CompanyRun }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Awaited<ReturnType<typeof readCompanyRunTranscript>> | null | undefined>(undefined)
  useEffect(() => {
    const request = new AbortController()
    void readCompanyRunTranscript(selected.runId, request.signal).then(
      (result) => { if (!request.signal.aborted) setResult(result) },
      () => { if (!request.signal.aborted) setResult(null) }
    )
    return () => request.abort()
  }, [selected.runId, attempt])

  const run = result?.run ?? selected
  return <div className="lk-home-scroll lk-run-detail">
    <section className="lk-run-summary" aria-label="Run details">
      <h2><bdi>{companyRunTitle(run)}</bdi></h2>
      <dl>
        <div><dt>Agent</dt><dd><bdi>{run.agentName}</bdi></dd></div>
        <div><dt>Status</dt><dd><bdi>{run.status}</bdi></dd></div>
        {run.goalNumber === undefined ? <div><dt>Goal</dt><dd>Not reported</dd></div> : null}
        {run.createdAt ? <div><dt>Created</dt><dd><RunTime at={run.createdAt} /></dd></div> : null}
        {run.startedAt ? <div><dt>Started</dt><dd><RunTime at={run.startedAt} /></dd></div> : null}
      </dl>
    </section>
    {result === undefined ? <p role="status">Loading transcript…</p> : result === null ? <div>
      <p role="status">Could not load this transcript. Check Tailscale and retry.</p>
      <button type="button" className="lk-secondary" onClick={() => { setResult(undefined); setAttempt(attempt + 1) }}>Retry</button>
    </div> : !result.available ? <p role="status">Transcript unavailable for this run.</p> : <>
      {result.truncated ? <p className="lk-ops-hint" role="status">This transcript is truncated. Some messages or text may be missing.</p> : null}
      {result.messages.length ? <ol className="lk-run-messages" aria-label="Transcript messages">
        {result.messages.map((message, index) => <li key={index}>
          <strong>{roles[message.role]}</strong><p className="lk-run-text" dir="auto">{message.text}</p>
        </li>)}
      </ol> : <p role="status">No messages reported for this run.</p>}
    </>}
  </div>
}

export function LkCompanyRunBrowser({ view, onSelect, header }: { view: CompanyRunView; onSelect: (run: CompanyRun) => void; header: ReactNode }) {
  const [groups, setGroups] = useState<ReturnType<typeof mergeCompanyRunGroups>>([])
  const [next, setNext] = useState<string | null>(null)
  const [historyLimited, setHistoryLimited] = useState(false)
  const [failed, setFailed] = useState<{ before?: string } | null>(null)
  const [request, setRequest] = useState<{ before?: string } | null>(() => view.direct ? null : {})
  const used = useRef(new Set<string>())

  useEffect(() => {
    if (!request) return
    const cancel = new AbortController()
    const { before } = request
    void readCompanyRuns(before, cancel.signal).then((page) => {
      if (cancel.signal.aborted) return
      if (before !== undefined) used.current.add(before)
      setGroups((previous) => mergeCompanyRunGroups(previous, page.groups))
      setNext(page.next !== null && !used.current.has(page.next) ? page.next : null)
      if (page.historyLimited) setHistoryLimited(true)
      setRequest(null)
    }, () => {
      if (!cancel.signal.aborted) { setFailed(request); setRequest(null) }
    })
    return () => cancel.abort()
  }, [request])

  return <main className="lk-home" aria-label={view.run ? 'Run transcript' : 'Paperclip runs'}>
    {header}
    {!view.direct ? <div className="lk-list-scroll lk-run-history" hidden={Boolean(view.run)}>
      <p className="lk-run-guide lk-ops-hint">Open a run to read its transcript. Paperclip runs are read only.</p>
      {historyLimited ? <p className="lk-run-guide lk-ops-hint" role="status">Paperclip history is limited. Some older runs may not be available.</p> : null}
      {groups.map(({ agentId, agentName, runs }) => <section key={agentId} className="lk-list-section" aria-label={agentName}>
        <h2><bdi>{agentName}</bdi></h2>
        {runs.map((run) => {
          const at = run.createdAt ?? run.startedAt
          return <button key={run.runId} type="button" className="lk-chat-row lk-run-row" onClick={() => onSelect(run)}>
            <ChatIcon size={16} />
            <span className="lk-row-text"><strong><bdi>{companyRunTitle(run)}</bdi></strong><small><bdi>{run.status}</bdi></small></span>
            {at ? <RunTime at={at} /> : null}
          </button>
        })}
      </section>)}
      {request || failed || next !== null || !groups.length ? <div className="lk-list-end">
        {request ? <span role="status">{groups.length ? 'Loading older runs…' : 'Loading Paperclip runs…'}</span>
          : failed ? <>
            <span role="status">{groups.length ? 'Could not load older runs.' : 'Could not load Paperclip runs. Check Tailscale and retry.'}</span>
            <button className="lk-secondary" type="button" onClick={() => { setRequest(failed); setFailed(null) }}>Retry</button>
          </> : next !== null ? <button className="lk-secondary" type="button" onClick={() => setRequest({ before: next })}>Load older runs</button>
            : <span role="status">No Paperclip runs to show.</span>}
      </div> : null}
    </div> : null}
    {view.run ? <Transcript key={view.run.runId} selected={view.run} /> : null}
  </main>
}

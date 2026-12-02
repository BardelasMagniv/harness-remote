import { useEffect, useRef, useState } from "react"
import type { LkHomeData } from "./home-dashboard"
import { collectStandupEvidence, type StandupEvidence } from "./standup-evidence"

const DAY_MS = 86_400_000

export function LkStandup({ home }: { home: LkHomeData }) {
  const latest = useRef(home)
  latest.current = home
  const [snapshot, setSnapshot] = useState<StandupEvidence>()
  const [period, setPeriod] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const key = JSON.stringify(home.machines.map(({ key, state }) => [key, state]))
  useEffect(() => {
    if (home.loading) return
    const cancel = new AbortController()
    const until = Date.now()
    setSnapshot(undefined)
    void collectStandupEvidence({ ...latest.current, since: until - period * DAY_MS, until, signal: cancel.signal }).then((evidence) => {
      if (!cancel.signal.aborted) setSnapshot(evidence)
    })
    return () => cancel.abort()
  }, [home.loading, key, period, refresh])
  return <div className="lk-home-scroll lk-standup">
    <div className="lk-standup-toolbar">
      <label>Period <select value={period} onChange={(event) => setPeriod(Number(event.target.value))}><option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option></select></label>
      <button type="button" className="lk-secondary" disabled={!snapshot} onClick={() => setRefresh((value) => value + 1)}>Refresh</button>
    </div>
    <p className="lk-ops-hint">Based on the latest 24 messages per session, not a full transcript or a model-generated report.</p>
    {!snapshot ? <div className="lk-empty" role="status"><strong>Reading session activity…</strong></div> : <>
      {snapshot.connected < snapshot.total ? <p className="lk-ops-hint" role="status">{snapshot.total - snapshot.connected} paired connection(s) unavailable.</p> : null}
      {snapshot.limited ? <p className="lk-ops-hint">Showing up to 12 sessions per connection. Pending and running sessions come first.</p> : null}
      {!snapshot.turns.length ? <div className="lk-empty" role="status"><strong>{snapshot.connected ? "No session activity in this period" : "No connected machines"}</strong></div> : null}
      {snapshot.turns.map(({ chat, turn }) => <article className="lk-standup-row" key={chat.key}>
        <button type="button" className="lk-ops-open" onClick={chat.open} disabled={chat.disabled}>
          <strong><bdi>{chat.title}</bdi></strong><small><bdi>{chat.subtitle}</bdi>{chat.tag ? <> <span className="lk-lane-tag">{chat.tag}</span></> : null}</small>
        </button>
        {turn.done || turn.doing || turn.blocked ? <dl>
          {turn.blocked ? <div><dt>Blocked</dt><dd><bdi>{turn.blocked}</bdi></dd></div> : null}
          {turn.doing ? <div><dt>In progress</dt><dd><bdi>{turn.doing}</bdi></dd></div> : null}
          {turn.done ? <div><dt>Done</dt><dd><bdi>{turn.done}</bdi></dd></div> : null}
        </dl> : null}
        {!turn.available ? <p className="lk-ops-hint">Transcript unavailable.</p> : !turn.done && !turn.doing && !turn.blocked ? <p className="lk-ops-hint">No completed reply or active work in the available messages.</p> : null}
      </article>)}
    </>}
  </div>
}

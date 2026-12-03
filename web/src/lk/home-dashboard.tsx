import { useEffect, useState } from "react"
import { CommandIcon, RefreshIcon, ServerIcon, StopCircleIcon } from "../Icons"
import { stopNativeSession } from "../native-session-stop"
import { api } from "../api"
import { LkSheet } from "./chat-shell"
import { homeActivity, type HomeChat, type HomeMachine, type HomeRequest, recentHomeChats } from "./home-data"
import { useHomeSnapshot } from "./use-home-snapshot"
import { LK_MACHINES } from "./machines"

export type LkHomeData = { loading: boolean; machines: HomeMachine[]; chats: HomeChat[]; requests: HomeRequest[]; attentionError?: string }

const precision = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const outcomeLabels = { finished: "Finished", stopped: "Stopped", error: "Error" }

function Quota({ title, meters }: { title: string; meters: readonly (readonly [string, number | undefined])[] }) {
  return <div className="lk-ops-quota"><strong>{title}</strong>{meters.map(([label, left]) =>
    <div className="lk-ops-meter" key={label}><span>{label}</span>{typeof left === "number" ? <>
      <progress value={left} max={100} aria-label={`${title} ${label} remaining`} />
      <small><bdi>{precision.format(left)}%</bdi> left</small>
    </> : <small>Unavailable</small>}</div>)}</div>
}

function elapsed(start: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

function SessionContext({ chat }: { chat: HomeChat }) {
  return <small><bdi>{chat.subtitle}</bdi>{chat.tag ? <> <span className="lk-lane-tag">{chat.tag}</span></> : null}</small>
}

export function LkHomeDashboard({ home }: { home: LkHomeData }) {
  const recent = recentHomeChats(home.chats)
  const running = home.chats.filter((chat) => chat.working)
  const { stats, activity, usage } = useHomeSnapshot(home.machines, [...running, ...recent.filter((chat) => !chat.working)])
  const [now, setNow] = useState(Date.now)
  const [confirmation, setConfirmation] = useState<{ chat: HomeChat; token: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const hasWorking = running.length > 0
  useEffect(() => {
    if (!hasWorking) return
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()) }, 1000)
    return () => window.clearInterval(timer)
  }, [hasWorking])
  const confirmationCurrent = confirmation && running.some(({ key, connectionKey, disabled }) => key === confirmation.chat.key && connectionKey === confirmation.chat.connectionKey && !disabled)
    && activity[confirmation.chat.key]?.operationToken === confirmation.token

  async function confirmStop() {
    const target = confirmation?.chat.target
    const token = confirmation?.token
    if (!confirmationCurrent || !target || !token || busy) return
    setBusy(true); setError("")
    try {
      const latest = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, true, true)
      if (homeActivity(latest.messages, true).operationToken !== token) throw new Error("This session has moved to another turn. Reopen it to check its status.")
      const stopped = await stopNativeSession(target, token)
      if (stopped.status !== "accepted") throw new Error("Stop delivery is not confirmed. You can retry this same request.")
      setConfirmation(undefined)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }

  return <div className="lk-home-scroll lk-ops-home">
    <div className="lk-ops-columns">
      <div className="lk-ops-column">
        <section className="lk-ops-panel" aria-label="Working now"><h2><CommandIcon size={17} /> Working now</h2>
          {!hasWorking && home.loading ? <div className="lk-ops-skeleton" role="status" aria-label="Loading running sessions" /> : null}
          {!hasWorking && !home.loading ? <p className="lk-ops-hint">No sessions are working right now.</p> : null}
          <div className="lk-ops-stack">{running.map((chat) => {
            const observed = activity[chat.key]
            const token = observed?.operationToken
            return <article className="lk-ops-work" key={chat.key}>
              <button type="button" className="lk-ops-open" disabled={chat.disabled} onClick={chat.open}><strong><bdi>{chat.title}</bdi></strong><SessionContext chat={chat} /><p><bdi>{observed?.step || (observed === undefined ? "Checking current step…" : "Working · no step reported")}</bdi></p></button>
              <div className="lk-ops-work-meta">{observed?.startedAt ? <time dir="ltr">{elapsed(observed.startedAt, now)}</time> : null}
                {chat.target?.canStop ? <button type="button" className="lk-icon lk-ops-stop" disabled={chat.disabled || !token} aria-label={`Stop ${chat.title}`} onClick={() => {
                  if (token) { setError(""); setConfirmation({ chat, token }) }
                }}><StopCircleIcon size={19} /></button> : null}
              </div>
            </article>
          })}</div>
        </section>
        <section className="lk-ops-panel lk-ops-recent-panel" aria-label="Recent sessions"><h2><RefreshIcon size={17} /> Recent</h2>
          {!recent.length ? <p className="lk-ops-hint">{home.loading ? "Loading recent sessions…" : "Sessions will appear here after you use them."}</p> : null}
          <div className="lk-ops-stack">{recent.map((chat) => {
            const outcome = chat.failed ? "error" : activity[chat.key]?.outcome
            return <article className="lk-ops-recent" key={chat.key}>
              <button type="button" className="lk-ops-open" disabled={chat.disabled} onClick={chat.open}><strong><bdi>{chat.title}</bdi></strong><SessionContext chat={chat} /></button>
              {outcome ? <span className="lk-ops-outcome" data-outcome={outcome}>{outcomeLabels[outcome]}</span> : null}
            </article>
          })}</div>
        </section>
      </div>
      <div className="lk-ops-column">
        <section className="lk-ops-panel" aria-label="Machines and limits"><h2><ServerIcon size={17} /> Machines &amp; limits</h2>
          <div className="lk-ops-stack">{LK_MACHINES.map((name) => {
            const connections = home.machines.filter((connection) => connection.name === name)
            const state = connections.some(({ state }) => state === "online") ? "online"
              : connections.some(({ state }) => state === "loading") ? "loading" : "offline"
            const values = state === "online" ? stats[name] : undefined
            const disk = values?.diskFreeGb
            return <article className="lk-ops-machine" key={name} data-state={state}>
              <header><i aria-hidden="true" /><strong>{name}</strong><small>{state === "online" ? "Online" : state === "loading" ? "Checking…" : connections.length ? "Offline" : "Not paired"}</small></header>
              {values ? <dl><div><dt>CPU</dt><dd dir="ltr">{precision.format(values.cpuPct)}%</dd></div><div><dt>RAM</dt><dd dir="ltr">{precision.format(values.memUsedGb)} / {precision.format(values.memTotalGb)} GB</dd></div><div><dt>Disk free</dt><dd data-low={typeof disk === "number" && disk < 20 || undefined}><bdi>{typeof disk === "number" ? `${precision.format(disk)} GB` : "Unavailable"}</bdi></dd></div></dl>
                : state === "online" ? values === null ? <p className="lk-ops-hint">Stats unavailable from this bridge.</p> : <div className="lk-ops-skeleton" role="status" aria-label="Checking machine stats" /> : null}
            </article>
          })}
          <article className="lk-ops-usage"><h3>Subscription limits</h3>
            {usage === undefined ? <div className="lk-ops-skeleton" role="status" aria-label="Checking subscription limits" /> : <>
              <p className="lk-ops-hint">Claude Code and Codex show OMP pools. Grok and Cursor show provider-reported usage for the connected subscription.</p>
              <Quota title="Claude Code" meters={[["5-hour", usage?.providers?.anthropic?.fiveHour], ["Weekly", usage?.providers?.anthropic?.weekly]]} />
              <Quota title="Codex" meters={[["5-hour", usage?.providers?.codex?.fiveHour], ["Weekly", usage?.providers?.codex?.weekly]]} />
              <Quota title="Grok" meters={[["SuperGrok weekly", usage?.providers?.grok?.weekly], ["GrokBot weekly", usage?.providers?.grok?.botWeekly]]} />
              <Quota title="Cursor" meters={[["Cursor models monthly", usage?.providers?.cursor?.monthly], ["Other models monthly", usage?.providers?.cursor?.otherMonthly]]} />
            </>}
          </article></div>
        </section>
      </div>
    </div>
    {confirmation ? <LkSheet title="Stop this turn?" busy={busy} onClose={() => setConfirmation(undefined)}>
      <p><bdi>{confirmation.chat.title}</bdi> will stop its current work. Session history is kept.</p>
      {!confirmationCurrent ? <p role="status">This turn is no longer current. Open its session to check the status.</p> : null}
      {error ? <p role="alert" className="lk-inline-error">{error}</p> : null}
      <div className="lk-ops-actions"><button type="button" className="lk-secondary" disabled={busy} onClick={() => setConfirmation(undefined)}>Cancel</button>
        <button type="button" className="lk-primary" disabled={busy || !confirmationCurrent} onClick={() => void confirmStop()}>Stop</button></div>
    </LkSheet> : null}
  </div>
}

import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { standupAvatar } from './standup-art'
import type { StandupState, StandupUpdate } from './standup-data'
import { LK_BACK_REQUEST } from './unified'
import './standup-call.css'

export type StandupSeat = Omit<StandupUpdate, 'available' | 'token'> & {
  key: string
  title: string
  context: string
  model?: string
  open?: () => void
  answer?: () => void
  stop?: () => Promise<void>
}

const LABEL: Record<StandupState, string> = { working: 'Working', blocked: 'Needs you', done: 'Replied', idle: 'Muted' }
const MARK: Record<StandupState, string> = { working: '⚙', blocked: '✋', done: '✓', idle: '◌' }
const SPEAKER_MS = 4_000
const stepTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })

const Portrait = memo(function Portrait({ seed }: { seed: string }) {
  // Only the built-in artwork goes through innerHTML. The seed is hashed, and all daemon text is
  // rendered by React as text. useId keeps the original artwork's SVG gradients instance-local.
  const id = useId().replace(/[^a-z0-9-]/gi, '')
  return <span className="everyone-art" aria-hidden="true" dangerouslySetInnerHTML={{ __html: standupAvatar(seed, `cast-${id}-`) }} />
})

function Helpers({ seat }: { seat: StandupSeat }) {
  if (!seat.helpers) return null
  const count = seat.helpers
  return <span className="call-helpers" title={`${count} helper ${count === 1 ? 'call' : 'calls'} in recent steps`}>
    {Array.from({ length: Math.min(count, 2) }, (_, index) => <span className="call-pip" key={index}><Portrait seed={`${seat.key}/helper/${index}`} /></span>)}
    {count > 2 ? <b>+{count - 2}</b> : null}
  </span>
}

function Camera({ seat }: { seat: StandupSeat }) {
  return <span className="call-camera"><Portrait seed={seat.key} />
    <span className={`status ${seat.state}`}>{seat.state === 'blocked' ? null : <span aria-hidden="true">{MARK[seat.state]} </span>}{LABEL[seat.state]}</span>
    {seat.state === 'blocked' ? <span className="prop blocked" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#ffcc77" stroke="#593514" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V7a1.5 1.5 0 0 1 3 0v4-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 1 1 3 0v6-3a1.5 1.5 0 0 1 3 0v5c0 4-2 7-6 7h-2c-2 0-3.3-1-4.5-2.5l-4-5a1.5 1.5 0 0 1 2.4-1.8L8 14Z" /></svg></span> : null}
    <Helpers seat={seat} />
    <span className="tag"><b><bdi>{seat.title}</bdi></b></span>
  </span>
}

function CallDialog({ title, close, children, busy = false }: { title: string; close: () => void; children: ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const latest = useRef({ close, busy }); latest.current = { close, busy }
  useEffect(() => {
    const element = ref.current
    const previous = document.activeElement
    element?.showModal()
    const back = (event: Event) => {
      event.preventDefault(); event.stopImmediatePropagation()
      if (!latest.current.busy) latest.current.close()
    }
    window.addEventListener(LK_BACK_REQUEST, back, true)
    return () => {
      window.removeEventListener(LK_BACK_REQUEST, back, true)
      element?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return <dialog className="lk-standup-call call-dialog" ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) close() }}>
    <header className="call-dialog-head"><h2 id={titleId}>{title}</h2><button className="btn call-square" type="button" onClick={close} disabled={busy} aria-label="Close">✕</button></header>
    {children}
  </dialog>
}

type Playback = { order: readonly StandupSeat[]; index: number; running: boolean; elapsed: number; started: number; step: number }

function elapsedText(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function StandupCall({ seats, toolbar, notice, onAnswerFallback }: {
  seats: readonly StandupSeat[]; toolbar?: ReactNode; notice?: string; onAnswerFallback?: () => void
}) {
  const [view, setView] = useState<'call' | 'tree'>('call')
  const [spot, setSpot] = useState<string>()
  const [recap, setRecap] = useState(false)
  const [playback, setPlayback] = useState<Playback>()
  const [now, setNow] = useState(0)
  const [stop, setStop] = useState<{ confirm: () => Promise<void>; busy: boolean; error?: string }>()
  const touch = useRef<{ x: number; y: number } | undefined>(undefined)
  const stage = useRef<HTMLDivElement>(null)
  let working = 0, blocked = 0, doneToday = 0
  for (const seat of seats) {
    if (seat.state === 'working') working++
    else if (seat.state === 'blocked') blocked++
    if (seat.doneToday) doneToday++
  }
  const spotlight = seats.find((seat) => seat.key === spot)
  const speaker = playback?.order[playback.index]
  const finished = Boolean(playback && !speaker)
  const currentRun = playback?.running && speaker
  const clock = playback ? playback.elapsed + (currentRun ? Math.max(0, now - playback.started) : 0) : 0

  useEffect(() => {
    if (!currentRun || !playback) return
    let displayedSecond = -1
    const tick = () => {
      const time = performance.now()
      const second = Math.floor((playback.elapsed + time - playback.started) / 1000)
      if (second !== displayedSecond) { displayedSecond = second; setNow(time) }
      if (time - playback.step < SPEAKER_MS) return
      const next = playback.index + 1
      if (next >= playback.order.length) {
        setPlayback({ ...playback, index: next, running: false, elapsed: playback.elapsed + time - playback.started }); setRecap(true)
      } else {
        setPlayback({ ...playback, index: next, step: time })
      }
    }
    const pauseIfHidden = () => {
      if (document.hidden) setPlayback((previous) => {
        if (!previous?.running) return previous
        const time = performance.now()
        return { ...previous, running: false, elapsed: previous.elapsed + time - previous.started, step: time - previous.step }
      })
    }
    const timer = window.setInterval(tick, 80)
    document.addEventListener('visibilitychange', pauseIfHidden)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', pauseIfHidden) }
  }, [currentRun, playback])

  useEffect(() => {
    if (!speaker) return
    stage.current?.querySelector('.speaking')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [speaker?.key, view])

  function pause() {
    setPlayback((p) => {
      if (!p?.running) return p
      const time = performance.now()
      return { ...p, running: false, elapsed: p.elapsed + time - p.started, step: time - p.step }
    })
  }
  function resume() {
    const time = performance.now(); setNow(time)
    setPlayback((p) => p ? { ...p, running: true, started: time, step: time - Math.min(p.step, SPEAKER_MS) } : p)
  }
  function start() {
    const time = performance.now(); setNow(time); setView('call')
    setPlayback({ order: seats, index: 0, running: true, elapsed: 0, started: time, step: time })
  }
  function seek(offset: number) {
    const time = performance.now()
    setPlayback((p) => p ? { ...p, index: Math.min(p.order.length - 1, Math.max(0, p.index + offset)), step: p.running ? time : 0 } : p)
  }
  function openSpot(key: string) { pause(); setStop(undefined); setSpot(key) }
  function moveSpot(offset: number) {
    const next = seats[seats.findIndex((seat) => seat.key === spot) + offset]
    if (next) openSpot(next.key)
  }
  function closeSpot() { setSpot(undefined); setStop(undefined) }
  async function stopTurn() {
    if (!stop || stop.busy) return
    setStop({ ...stop, busy: true })
    try { await stop.confirm(); setStop(undefined) }
    catch (error) { setStop({ ...stop, busy: false, error: error instanceof Error ? error.message : 'Stop could not be confirmed.' }) }
  }

  return <div className="lk-standup-call call-room" data-paused={speaker && !currentRun ? '' : undefined}>
    <div className="call-header">
      <div className="seg" role="group" aria-label="Standup views"><button type="button" className={view === 'call' ? 'on' : ''} aria-pressed={view === 'call'} onClick={() => setView('call')}>Call</button><button type="button" className={view === 'tree' ? 'on' : ''} aria-pressed={view === 'tree'} onClick={() => { pause(); setView('tree') }}>Tree</button></div>
      <div className="call-summary" aria-label="Room at a glance"><span className="working">{working} working</span><span className={blocked ? 'blocked' : ''}>{blocked} need you</span><span className="done">{doneToday} done today</span></div>
      <button className="btn" type="button" onClick={() => { pause(); setRecap(true) }}>Recap</button>
    </div>
    {toolbar ? <div className="call-tools">{toolbar}</div> : null}
    {notice ? <p className="call-notice" role="status">{notice}</p> : null}
    <div className="call-main">
      {view === 'call' && seats.length ? <nav className="call-roster" aria-label="Participants"><h3>Everyone · {seats.length}</h3>{seats.map((seat) => <button type="button" className={`rr k-${seat.state}${speaker?.key === seat.key ? ' speaking' : ''}`} key={seat.key} onClick={() => openSpot(seat.key)}><span className="n"><bdi>{seat.title}</bdi></span><span className="st"><bdi>{seat.caption}</bdi></span></button>)}</nav> : null}
      <div className="call-stage" ref={stage} data-view={view}>
        {!seats.length ? <p className="call-empty">{notice || 'No recent session activity.'}</p> : view === 'tree' ? <ul className="call-tree" aria-label="Helper tree">{seats.map((seat) => <li key={seat.key}><button type="button" className="btn" onClick={() => openSpot(seat.key)}><bdi>{seat.title}</bdi></button><span> {seat.helpers ? `${seat.helpers} ${seat.helpers === 1 ? 'helper call' : 'helper calls'}` : 'No helper calls recorded'}</span>{seat.helpers ? <ul><li>{seat.helpers === 1 ? 'Helper from this session’s recent activity' : 'Helpers from this session’s recent activity'}</li></ul> : null}</li>)}</ul>
          : seats.map((seat) => <button type="button" className={`tile everyone-card ${seat.state}${speaker?.key === seat.key ? ' speaking' : ''}`} key={seat.key} onClick={() => openSpot(seat.key)} aria-haspopup="dialog">
            <Camera seat={seat} /><span className="everyone-label"><span className="everyone-state"><bdi>{[seat.context, seat.model].filter(Boolean).join(' · ')}</bdi></span><span className="call-caption"><bdi>{seat.caption}</bdi></span></span>
          </button>)}
      </div>
    </div>
    {speaker && view === 'call' && playback ? <div className="call-bubble" aria-live="polite"><small><bdi>{speaker.title}</bdi> · {playback.index + 1} of {playback.order.length}</small><strong><bdi>{speaker.caption}</bdi></strong></div> : null}
    <footer className="call-footer">
      {speaker && playback ? <><button className="btn call-square call-transport" type="button" aria-label="Previous participant" onClick={() => seek(-1)} disabled={playback.index === 0}>‹</button><button className="btn" type="button" onClick={playback.running ? pause : resume}>{playback.running ? 'Pause' : 'Resume'}</button><button className="btn" type="button" onClick={() => setPlayback(undefined)}>End standup</button><button className="btn call-square call-transport" type="button" aria-label="Next participant" onClick={() => seek(1)} disabled={playback.index === playback.order.length - 1}>›</button></> : <button className="btn call-start" type="button" disabled={!seats.length} onClick={start}>{finished ? 'Replay standup' : <><span aria-hidden="true">▶ </span>Start standup</>}</button>}
      <time className="call-clock" aria-label="Elapsed time">{elapsedText(clock)}</time>
    </footer>
    {spotlight ? <CallDialog title="Spotlight" close={closeSpot} busy={stop?.busy}>
      <div className="meeting-turn">
        <div className={`tile call-spot-art ${spotlight.state}`} onTouchStart={(event) => { const first = event.changedTouches[0]; touch.current = { x: first.clientX, y: first.clientY } }} onTouchEnd={(event) => {
          const begin = touch.current; touch.current = undefined; if (!begin || stop) return
          const end = event.changedTouches[0], x = end.clientX - begin.x, y = end.clientY - begin.y
          if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 1.4) moveSpot(x < 0 ? 1 : -1)
        }}><Camera seat={spotlight} /></div>
        <p className="call-context"><bdi>{[spotlight.context, spotlight.model].filter(Boolean).join(' · ')}</bdi></p>
        {([['Done', spotlight.done], ['Doing', spotlight.doing], ['Blocked', spotlight.blocked]] as const).map(([label, text]) => <section key={label}><h3>{label}</h3><p><bdi>{text}</bdi></p></section>)}
        <section><h3>Recent steps</h3>{spotlight.steps.length ? <ol className="call-steps">{spotlight.steps.map(({ label, at }, index) => <li key={index}>{at ? <time>{stepTime.format(at)}</time> : null}<span>{label}</span></li>)}</ol> : <p>No steps recorded.</p>}</section>
        {spotlight.helpers ? <p className="call-context">Helper pictures come from task calls, not a live attendance list.</p> : null}
      </div>
      <div className="meeting-actions">
        {stop ? <><span>Stop this turn? Session history is kept.</span>{stop.error ? <span role="alert">{stop.error}</span> : null}<button className="btn" type="button" disabled={stop.busy} onClick={() => setStop(undefined)}>Cancel</button><button className="btn stop-action" type="button" disabled={stop.busy || !spotlight.stop} onClick={() => void stopTurn()}>Stop turn</button></> : <>
          <div className="call-spot-nav"><button className="btn call-square" type="button" aria-label="Previous participant" disabled={seats[0]?.key === spot} onClick={() => moveSpot(-1)}>‹</button><button className="btn call-square" type="button" aria-label="Next participant" disabled={seats[seats.length - 1]?.key === spot} onClick={() => moveSpot(1)}>›</button></div>
          {spotlight.open ? <button className="btn" type="button" onClick={spotlight.open}>Open session</button> : null}
          {spotlight.stop ? <button className="btn stop-action" type="button" onClick={() => { if (spotlight.stop) setStop({ confirm: spotlight.stop, busy: false }) }}>Stop</button> : null}
          {spotlight.state === 'blocked' && (spotlight.answer || onAnswerFallback) ? <button className="btn call-start" type="button" onClick={spotlight.answer ?? onAnswerFallback}>Answer</button> : null}
        </>}
      </div>
    </CallDialog> : null}
    {recap ? <CallDialog title="Standup recap" close={() => setRecap(false)}><div className="call-recap"><p>{working} working · {blocked} need you · {doneToday} done today</p><ul>{seats.map((seat) => <li key={seat.key}><bdi>{seat.title}</bdi><span><bdi>{seat.caption}</bdi></span></li>)}</ul><p className="call-context">Done today counts sessions with a recorded reply since midnight. Standup does not send prompts.</p></div></CallDialog> : null}
  </div>
}

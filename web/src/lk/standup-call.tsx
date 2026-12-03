import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { standupAvatar } from './standup-art'
import type { StandupState, StandupUpdate } from './standup-data'
import { LK_BACK_REQUEST } from './unified'
import { listZoomVoices } from './voice-device'
import { createZoomRadio, createZoomSpeech } from './zoom-audio'
import { importZoomAvatar } from './zoom-avatar'
import { ZoomSettings } from './zoom-controls'
import { zoomCopy, zoomStatusCopy, type ZoomLocale } from './zoom-copy'
import { createZoomEffects, type ZoomReaction } from './zoom-effects'
import { recordZoomVideo, saveZoomVideo, supportsZoomExport } from './zoom-export'
import { ZoomHistory } from './zoom-history'
import { createZoomPlayback, zoomHash, type ZoomLine, type ZoomPlaybackState } from './zoom-playback'
import { type ZoomPreferences, type ZoomSkin } from './zoom-preferences'
import { zoomRiso } from './zoom-riso.js'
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

const LABEL: Record<StandupState, string> = { working: 'Working', blocked: 'Needs you', done: 'Replied', idle: 'Idle' }
const MARK: Record<StandupState, string> = { working: '⚙', blocked: '✋', done: '✓', idle: '◌' }
const TIME_FORMATS = {
  he: new Intl.DateTimeFormat('he', { hour: '2-digit', minute: '2-digit' }),
  en: new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }),
}
const YOU = 'zoom/you'
const CATS = ['biscuit', 'cinnamon', 'earl-grey', 'lead', 'miso', 'mochi', 'oreo', 'patches', 'salem', 'smokey']
const CAT_ART = import.meta.glob<string>('./zoom-cats/*.png', { eager: true, import: 'default', query: '?url' })
const SHORTCUTS = [
  ['Space', 'Play or pause'], ['M', 'Mute or unmute'], ['T', 'Switch Call / Tree'], ['R', 'Recap'],
  ['L', 'Transcript'], ['← / →', 'Previous / next update'], ['N / Shift+N', 'Next / previous highlight'], ['G', 'Go to a request'], ['?', 'Keyboard shortcuts'],
]

function ReactionGraphic({ kind }: { kind: ZoomReaction }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === '☕' ? <path d="M4 10h14v3a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6v-3Zm14 1h1a2.5 2.5 0 0 1 0 5h-1M3 21h17M8 7c2-1-1-2 1-4m4 4c2-1-1-2 1-4" />
      : kind === '🎉' ? <path d="M4 20 8 8l8 8-12 4Zm6-10 3 7m2-8 2-3m1 7 3-1M12 6l-1-3m7-1 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z" />
        : <path d="M9 12 6 6a1 1 0 0 1 2-1l3 5-2-6a1 1 0 0 1 2-1l2 6-1-6a1 1 0 0 1 2 0l1 6V5a1 1 0 0 1 2 0v9a6 6 0 0 1-11 4l-3-4a1.5 1.5 0 0 1 2-2l4 3m11-7 2-2m-3 7 3-1" />}
  </svg>
}

function latestShare(seat: StandupSeat) {
  for (let i = seat.events.length - 1; i >= 0; i--) if (seat.events[i].screen) return seat.events[i]
  return undefined
}

const Portrait = memo(function Portrait({ seed, skin, custom }: { seed: string; skin: ZoomSkin; custom?: string }) {
  // Only the built-in artwork goes through innerHTML. The seed is hashed, and all daemon text is
  // rendered by React as text. useId keeps the original artwork's SVG gradients instance-local.
  const id = useId().replace(/[^a-z0-9-]/gi, '')
  const uid = `cast-${id}-`
  const cat = seed === YOU ? 'you' : CATS[zoomHash(seed) % CATS.length]
  return <span className={`everyone-art zoom-${skin}${custom ? ' zoom-custom' : ''}`} aria-hidden="true">
    <span className="zoom-room-art" dangerouslySetInnerHTML={{ __html: skin === 'riso' && !custom ? zoomRiso(seed === YOU ? 'user' : seed, uid) : standupAvatar(seed, uid) }} />
    {custom ? <img className="zoom-custom-avatar" src={custom} alt="" /> : skin === 'cats' ? <><img className="zoom-cat" src={CAT_ART[`./zoom-cats/${cat}.png`]} alt="" /><img className="zoom-cat zoom-cat-talk" src={CAT_ART[`./zoom-cats/${cat}-talk.png`]} alt="" /></> : null}
    {skin === 'grove' || skin === 'haunt' ? <svg className="zoom-theme" viewBox="0 0 100 75" preserveAspectRatio="xMidYMid slice">
      {skin === 'grove' ? <><path fill="#275348" d="M0 0h20l-8 8 8 2-11 6 5 6-14 2Zm100 75H79l9-9-8-6 12-3-4-8 12-2Z"/><path fill="#b9dc79" d="m5 9 8-7 2 3-4 8Zm90 53-8 7-2-3 4-8Z"/><circle cx="86" cy="22" r="2" fill="#f5d56a"/><circle cx="13" cy="38" r="1.6" fill="#f5d56a"/></> : <><path fill="#20122e" d="M0 0h100v9c-10-3-12 6-20 3-10-7-20 4-24 1C44 4 35 16 27 9 14 2 9 11 0 8Z"/><circle cx="81" cy="24" r="7" fill="#ffda90"/><path fill="#4a2e62" d="M17 20q5 3 6 0 1 4 5 2l-4 5-2-1-3 1Z"/><ellipse cx="86" cy="67" rx="10" ry="6" fill="#ea8a39"/><path stroke="#643954" strokeWidth="2" d="m84 67 3 2 3-2m-5-5v-4"/></>}
    </svg> : null}
  </span>
})

function Helpers({ seat, skin, t }: { seat: StandupSeat; skin: ZoomSkin; t: ReturnType<typeof zoomCopy> }) {
  if (!seat.helpers) return null
  const count = seat.helpers
  return <span className="call-helpers" title={t(count === 1 ? '{n} helper call' : '{n} helper calls', count)}>
    {Array.from({ length: Math.min(count, 2) }, (_, index) => <span className="call-pip" key={index}><Portrait seed={`${seat.key}/helper/${index}`} skin={skin} /></span>)}
    {count > 2 ? <b>+{count - 2}</b> : null}
  </span>
}

function Camera({ seat, skin, t, avatar, share }: { seat: StandupSeat; skin: ZoomSkin; t: ReturnType<typeof zoomCopy>;
  avatar?: string; share?: { screen?: string; diff?: boolean } }) {
  return <span className="call-camera"><Portrait seed={seat.key} skin={skin} custom={avatar} />
    {share?.screen ? <span className="zoom-shared-screen"><strong>{t(share.diff ? 'Shared diff' : 'Shared tool output')}</strong>
      <code dir="ltr">{share.screen.split('\n').map((line, index) => <span key={index} data-diff={share.diff ? line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : undefined : undefined}>{line || ' '}</span>)}</code>
    </span> : null}
    <span className={`status ${seat.state}`}>{seat.state === 'blocked' ? null : <span aria-hidden="true">{MARK[seat.state]} </span>}{t(LABEL[seat.state])}</span>
    {seat.state === 'blocked' ? <span className="prop blocked" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#ffcc77" stroke="#593514" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V7a1.5 1.5 0 0 1 3 0v4-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 1 1 3 0v6-3a1.5 1.5 0 0 1 3 0v5c0 4-2 7-6 7h-2c-2 0-3.3-1-4.5-2.5l-4-5a1.5 1.5 0 0 1 2.4-1.8L8 14Z" /></svg></span> : null}
    <Helpers seat={seat} skin={skin} t={t} />
    <span className="tag"><b><bdi>{seat.title}</bdi></b></span>
  </span>
}

function CallDialog({ title, close, children, locale, busy = false }: { title: string; close: () => void; children: ReactNode; locale: ZoomLocale; busy?: boolean }) {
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
  return <dialog className="lk-standup-call call-dialog" lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'} ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) close() }}>
    <header className="call-dialog-head"><h2 id={titleId}>{title}</h2><button className="btn call-square" type="button" onClick={close} disabled={busy} aria-label={zoomCopy(locale)('Close')}>✕</button></header>
    {children}
  </dialog>
}

function elapsedText(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function StandupCall({ seats, toolbar, notice, onAnswerFallback, preferences, onPreferences, locale, onRoundComplete }: {
  seats: readonly StandupSeat[]; toolbar?: ReactNode; notice?: string; onAnswerFallback?: () => void
  preferences: ZoomPreferences; onPreferences(patch: Partial<ZoomPreferences>): void; locale: ZoomLocale; onRoundComplete(at: number): void
}) {
  const t = zoomCopy(locale)
  const statusText = (text: string) => zoomStatusCopy(text, locale)
  const [view, setView] = useState<'call' | 'tree' | 'transcript'>('call')
  const [spot, setSpot] = useState<string>()
  const [panel, setPanel] = useState<'recap' | 'settings' | 'keys'>()
  const [copyStatus, setCopyStatus] = useState('')
  const [playback, setPlayback] = useState<ZoomPlaybackState>()
  const [starting, setStarting] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [reaction, setReaction] = useState<{ kind: ZoomReaction; id: number }>()
  const [radioError, setRadioError] = useState(false)
  const [radioArmed, setRadioArmed] = useState(false)
  const [avatarStatus, setAvatarStatus] = useState('')
  const [exportStatus, setExportStatus] = useState('')
  const [exporting, setExporting] = useState(false)
  const [stop, setStop] = useState<{ confirm: () => Promise<void>; busy: boolean; error?: string }>()
  const touch = useRef<{ x: number; y: number } | undefined>(undefined)
  const stage = useRef<HTMLDivElement>(null)
  const notes = useRef<HTMLTextAreaElement>(null)
  const startRequest = useRef<AbortController | undefined>(undefined)
  const video = useRef<AbortController | undefined>(undefined)
  const roundStarted = useRef<number>(0)
  const recordedSeats = useRef<readonly StandupSeat[]>([])
  const [effects] = useState(createZoomEffects)
  const [speech] = useState(createZoomSpeech)
  const [radio] = useState(() => createZoomRadio(setRadioError))
  const [player] = useState(() => createZoomPlayback({ publish: setPlayback, speak: speech.speak }))
  const keyHandler = useRef<((event: KeyboardEvent) => void) | undefined>(undefined)
  let working = 0, blocked = 0, doneToday = 0
  for (const seat of seats) {
    if (seat.state === 'working') working++
    else if (seat.state === 'blocked') blocked++
    if (seat.doneToday) doneToday++
  }
  const detached = recordedSeats.current.find((seat) => seat.key === spot)
  const spotlight = seats.find((seat) => seat.key === spot)
    ?? (detached && { ...detached, open: undefined, stop: undefined, answer: undefined })
  const speaker = playback?.active
  const finished = playback?.finished
  const running = playback?.running === true
  const audioOff = preferences.muted || preferences.volume === 0
  const captionsOn = preferences.captions || audioOff || playback?.unavailable || !playback?.speaking
  const userText = (language: ZoomLocale) => zoomCopy(language)(blocked === 0 ? 'No requests are waiting for you.' : blocked === 1 ? 'One session is waiting for you.' : '{n} sessions are waiting for you.', blocked)
  const you: StandupSeat = { key: YOU, title: t('Your update'), context: '', state: 'idle', caption: userText(locale), done: '', doing: '', blocked: '', steps: [], events: [], spans: [], helpers: 0, doneToday: false }
  const liveSeats = preferences.you ? [...seats, you] : seats
  const stageSeats = speaker ? recordedSeats.current : liveSeats

  useEffect(() => {
    const hide = () => {
      if (!document.hidden) return
      if (startRequest.current) { startRequest.current.abort(); startRequest.current = undefined; setStarting(false) }
      player.pause(); effects.stop(); radio.stop(); setRadioArmed(false)
    }
    const keydown = (event: KeyboardEvent) => keyHandler.current?.(event)
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('keydown', keydown)
    return () => {
      startRequest.current?.abort()
      video.current?.abort()
      player.dispose(); effects.close(); speech.close(); radio.stop()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('keydown', keydown)
    }
  }, [player, effects, speech, radio])

  useEffect(() => {
    radio.update(radioArmed && !audioOff && !exporting && !document.hidden ? preferences.station : '', preferences.radioVolume * preferences.volume, playback?.speaking === true)
  }, [radio, radioArmed, audioOff, exporting, preferences.station, preferences.radioVolume, preferences.volume, playback?.speaking])

  useEffect(() => {
    player.configure(preferences)
    if (audioOff || !preferences.sounds) effects.stop()
  }, [player, preferences, audioOff, effects])

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setElapsed((seconds) => seconds + 1), 1_000)
    return () => window.clearInterval(timer)
  }, [running])

  useEffect(() => {
    if (!running || playback?.speaking || audioOff || !preferences.sounds || !working) return
    const timer = window.setInterval(() => effects.play('typing', preferences.volume), 1_350)
    return () => window.clearInterval(timer)
  }, [running, playback?.speaking, audioOff, preferences.sounds, preferences.volume, working, effects])

  useEffect(() => {
    if (!finished) return
    if (roundStarted.current) { onRoundComplete(roundStarted.current); roundStarted.current = 0 }
    setPanel('recap')
    setCopyStatus('')
  }, [finished, onRoundComplete])

  useEffect(() => {
    if (!speaker || view !== 'call') return
    stage.current?.querySelector('.zoom-current')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: !preferences.motion || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [speaker?.key, view, preferences.motion])

  function chooseView(next: typeof view) { if (next !== 'call') pause(); setView(next) }
  function openPanel(next: NonNullable<typeof panel>) { pause(); setCopyStatus(''); setExportStatus(''); setPanel(next) }
  function toggleMute() {
    if (preferences.muted && preferences.sounds && preferences.volume) effects.enable()
    onPreferences({ muted: !preferences.muted })
  }
  function pause() {
    if (startRequest.current) { startRequest.current.abort(); startRequest.current = undefined; setStarting(false) }
    player.pause(); effects.stop()
  }
  function resume() { setView('call'); if (preferences.sounds && !audioOff) effects.enable(); if (preferences.engine !== 'device') speech.prime(); player.resume() }
  async function start(replay = false, history?: readonly ZoomLine[]) {
    if (startRequest.current || (!seats.length && !replay)) return
    const lines: readonly ZoomLine[] = history ?? (replay && playback?.order.length ? playback.order : liveSeats.map((seat) => {
      const localized = { en: seat.key === YOU ? userText('en') : seat.caption, he: seat.key === YOU ? userText('he') : zoomStatusCopy(seat.caption, 'he') }
      return { key: seat.key, title: seat.title, text: localized[locale], localized }
    }))
    const request = new AbortController()
    startRequest.current = request
    setStarting(true); setPanel(undefined); setView('call'); setElapsed(0)
    if (preferences.sounds && !audioOff) effects.enable()
    if (preferences.engine !== 'device' && !audioOff) speech.prime()
    setRadioArmed(Boolean(preferences.station))
    const at = Date.now()
    try {
      const catalog = await listZoomVoices(AbortSignal.any([request.signal, AbortSignal.timeout(1_500)])).catch(() => [])
      if (request.signal.aborted || document.hidden) return
      roundStarted.current = replay || history ? 0 : at
      if (!replay) recordedSeats.current = liveSeats
      player.start(lines, catalog)
    } finally {
      if (!request.signal.aborted) { startRequest.current = undefined; setStarting(false) }
    }
  }

  function react(kind: ZoomReaction) {
    setReaction((last) => ({ kind, id: (last?.id ?? 0) + 1 }))
    if (!preferences.sounds || audioOff) return
    effects.enable(); effects.play(kind, preferences.volume)
  }
  useEffect(() => {
    if (!reaction) return
    const timer = window.setTimeout(() => setReaction(undefined), 1_150)
    return () => window.clearTimeout(timer)
  }, [reaction])

  function openRequest() {
    const seat = seats.find((item) => item.state === 'blocked' && item.answer)
    pause()
    if (seat?.answer) seat.answer()
    else onAnswerFallback?.()
  }
  keyHandler.current = (event) => {
    if (panel || spot || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey
      || (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,[contenteditable]'))) return
    const key = event.key.toLowerCase()
    if (key === ' ' && !(event.target instanceof HTMLElement && event.target.closest('button,a'))) {
      event.preventDefault(); if (running) pause(); else if (speaker) resume(); else void start(Boolean(finished))
    } else if (key === 'm') toggleMute()
    else if (key === 't') chooseView(view === 'tree' ? 'call' : 'tree')
    else if (key === 'l') chooseView(view === 'transcript' ? 'call' : 'transcript')
    else if (key === 'r') openPanel('recap')
    else if (key === '?') openPanel('keys')
    else if (key === 'g' && blocked) openRequest()
    else if (key === 'n' && playback?.active?.at !== undefined) {
      const step = event.shiftKey ? -1 : 1
      for (let i = playback.index + step; i >= 0 && i < playback.order.length; i += step) {
        if (playback.order[i].highlight) { player.seek(i); break }
      }
    }
    else if (speaker && playback && key === 'arrowright') { event.preventDefault(); player.next() }
    else if (speaker && playback && key === 'arrowleft') { event.preventDefault(); player.seek(playback.index - 1) }
  }

  const recap = playback?.order.length ? playback.order : seats.map((seat) => ({ title: seat.title, key: seat.key, text: statusText(seat.caption), localized: { en: seat.caption, he: zoomStatusCopy(seat.caption, 'he') } }))
  const summary = [t('{n} working', working), t('{n} need you', blocked), t('{n} done today', doneToday)]
  const recapText = [`# ${t('Zoom recap')}`, '', summary.join(' · '), '', ...recap.map((line) => `- ${line.title}: ${line.text}`)].join('\n')
  async function copyRecap() {
    try { await navigator.clipboard.writeText(recapText); setCopyStatus('Recap copied.') }
    catch { setCopyStatus('Select and copy the recap.') }
  }
  useEffect(() => { if (copyStatus === 'Select and copy the recap.') { notes.current?.focus(); notes.current?.select() } }, [copyStatus])

  async function exportVideo() {
    if (video.current) { video.current.abort(); return }
    pause(); radio.stop()
    const request = new AbortController()
    video.current = request
    setExporting(true); setExportStatus('Preparing private video…')
    try {
      const blob = await recordZoomVideo(recap, preferences, request.signal, setExportStatus)
      request.signal.throwIfAborted()
      setExportStatus(await saveZoomVideo(blob) ? 'Video saved.' : 'Video not saved.')
    } catch { setExportStatus(request.signal.aborted ? 'Video not saved.' : 'Video recording failed.') }
    finally { video.current = undefined; setExporting(false) }
  }

  async function setAvatar(key: string, file?: File) {
    if (!file) return
    try {
      const image = await importZoomAvatar(file)
      onPreferences({ avatars: Object.fromEntries(Object.entries({ ...preferences.avatars, [key]: image }).slice(-40)) })
      setAvatarStatus('Avatar saved on this device.')
    } catch { setAvatarStatus('Choose a PNG, JPEG or WebP under 3 MB.') }
  }
  function removeAvatar(key: string) {
    const avatars = { ...preferences.avatars }; delete avatars[key]
    onPreferences({ avatars }); setAvatarStatus('Avatar removed.')
  }
  function openSpot(key: string) { pause(); setStop(undefined); setAvatarStatus(''); setSpot(key) }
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

  return <div className="lk-standup-call call-room" lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'} data-quiet-motion={preferences.motion ? undefined : ''}>
    <div className="call-header">
      <div className="seg" role="group" aria-label={t('Zoom views')}>{([['call', 'Call'], ['tree', 'Tree'], ['transcript', 'Transcript']] as const).map(([key, label]) => <button key={key} type="button" className={view === key ? 'on' : ''} aria-pressed={view === key} onClick={() => chooseView(key)}>{t(label)}</button>)}</div>
      <div className="call-summary" aria-label={t('Room at a glance')}><span className="working">{summary[0]}</span>{blocked ? <button type="button" className="blocked" onClick={openRequest}>{summary[1]}</button> : <span>{summary[1]}</span>}<span className="done">{summary[2]}</span></div>
      <button className="btn" type="button" onClick={() => openPanel('recap')}>{t('Recap')}</button>
    </div>
    <div className="call-tools">{toolbar}<button className="btn" type="button" onClick={() => openPanel('settings')}>{t('Zoom settings')}</button></div>
    {notice ? <p className="call-notice" role="status">{notice}</p> : null}
    {radioError && radioArmed && preferences.station && !audioOff ? <p className="call-notice" role="status">{t('Radio could not play.')}</p> : null}
    <div className="call-main">
      {view === 'call' && stageSeats.length ? <nav className="call-roster" aria-label={t('Participants')}><h3>{t('Everyone')} · {stageSeats.length}</h3>{stageSeats.map((seat) => <button type="button" className={`rr k-${seat.state}${speaker?.key === seat.key ? ' zoom-current' : ''}`} key={seat.key} onClick={() => seat.key === YOU ? openRequest() : openSpot(seat.key)}><bdi className="n" dir="auto">{seat.title}</bdi><span className="st"><bdi>{statusText(seat.caption)}</bdi></span></button>)}</nav> : null}
      <div className="call-stage" ref={stage} data-view={view}>
        {!(view === 'call' ? stageSeats.length : seats.length) ? <p className="call-empty">{notice || t('No recent session activity.')}</p> : view === 'tree' ? <ul className="call-tree" aria-label={t('Helper tree')}>{seats.map((seat) => <li key={seat.key}><button type="button" className="btn" onClick={() => openSpot(seat.key)}><bdi>{seat.title}</bdi></button><span> {seat.helpers ? t(seat.helpers === 1 ? '{n} helper call' : '{n} helper calls', seat.helpers) : t('No helper calls recorded')}</span>{seat.helpers ? <ul>{Array.from({ length: Math.min(seat.helpers, 20) }, (_, index) => <li key={index}><span className="call-pip"><Portrait seed={`${seat.key}/helper/${index}`} skin={preferences.skin} /></span> {t('Helper {n}', index + 1)}</li>)}</ul> : null}</li>)}</ul>
          : view === 'transcript' ? <ZoomHistory seats={seats} locale={locale} replay={(lines) => void start(false, lines)} open={openSpot} />
          : stageSeats.map((seat) => <button type="button" className={`tile everyone-card ${seat.state}${speaker?.key === seat.key ? playback?.speaking ? ' zoom-current speaking' : ' zoom-current' : ''}`} key={seat.key} onClick={() => seat.key === YOU ? openRequest() : openSpot(seat.key)} aria-haspopup={seat.key === YOU ? undefined : 'dialog'}>
            <Camera seat={seat} skin={preferences.skin} t={t} avatar={preferences.avatars[seat.key]}
              share={preferences.screen && speaker?.key === seat.key ? speaker.at !== undefined ? speaker : latestShare(seat) : undefined} /><span className="everyone-label"><span className="everyone-state"><bdi>{[seat.context, seat.model].filter(Boolean).join(' · ')}</bdi></span><span className="call-caption"><bdi>{statusText(seat.caption)}</bdi></span></span>
          </button>)}
      </div>
      {reaction && view === 'call' ? <span className="zoom-reaction" aria-hidden="true" key={reaction.id}><ReactionGraphic kind={reaction.kind} /></span> : null}
    </div>
    {speaker && view === 'call' && playback ? <div className="call-bubble" aria-live={playback.speaking && !audioOff ? 'off' : 'polite'}><small><bdi>{speaker.title}</bdi> · {playback.index + 1}{t(' of ')}{playback.order.length}</small>{captionsOn ? <strong><bdi>{speaker.text}</bdi></strong> : null}{playback.unavailable ? <small>{t('No on-device voice. Captions only for this update.')}</small> : null}</div> : null}
    {view === 'call' && (playback?.active || seats.length) ? <div className="zoom-position">
      <div className="zoom-reactions" role="group" aria-label={t('Reactions')}>{([['👏', 'Send applause'], ['☕', 'Coffee break'], ['🎉', 'Celebrate']] as const).map(([kind, label]) => <button type="button" key={kind} aria-label={t(label)} title={t(label)} onClick={() => react(kind)}><ReactionGraphic kind={kind} /></button>)}</div>
      {speaker && playback && playback.order.length > 1 ? <input type="range" min={0} max={playback.order.length - 1} step={1} value={playback.index} onChange={(event) => player.seek(event.target.valueAsNumber)} aria-label={t('Playback position')} /> : null}
    </div> : null}
    <footer className="call-footer">
      {speaker && playback ? <><button className="btn call-square call-transport" type="button" aria-label={t('Previous participant')} onClick={() => player.seek(playback.index - 1)} disabled={playback.index === 0}>‹</button><button className="btn" type="button" onClick={running ? pause : resume}>{t(running ? 'Pause' : 'Resume')}</button><button className="btn call-square call-transport" type="button" aria-label={t('Next participant')} onClick={player.next}>›</button><button className="btn" type="button" onClick={() => { pause(); player.end() }}>{t('End Zoom')}</button></> : <>
        <button className="btn call-start" type="button" disabled={!seats.length || starting} onClick={() => void start()}><span aria-hidden="true">▶ </span>{t('Start Zoom')}</button>
        {finished ? <button className="btn" type="button" disabled={starting} onClick={() => void start(true)}>{t('Replay')}</button> : null}
      </>}
      <button className="btn zoom-mute" type="button" aria-pressed={preferences.muted} onClick={toggleMute}>{t(preferences.muted ? 'Unmute' : 'Mute')}</button>
      <time className="call-clock" aria-label={t('Elapsed time')}>{elapsedText(elapsed * 1000)}</time>
    </footer>
    {spotlight ? <CallDialog title={t('Spotlight')} close={closeSpot} locale={locale} busy={stop?.busy}>
      <div className="meeting-turn">
        <div className={`tile call-spot-art ${spotlight.state}`} onTouchStart={(event) => { const first = event.changedTouches[0]; touch.current = { x: first.clientX, y: first.clientY } }} onTouchEnd={(event) => {
          const begin = touch.current; touch.current = undefined; if (!begin || stop) return
          const end = event.changedTouches[0], x = end.clientX - begin.x, y = end.clientY - begin.y
          if (Math.abs(x) > 50 && Math.abs(x) > Math.abs(y) * 1.4) moveSpot(x < 0 ? 1 : -1)
        }}><Camera seat={spotlight} skin={preferences.skin} t={t} avatar={preferences.avatars[spotlight.key]} /></div>
        <p className="call-context"><bdi>{[spotlight.context, spotlight.model].filter(Boolean).join(' · ')}</bdi></p>
        {([['Done', spotlight.done], ['Doing', spotlight.doing], ['Blocked', spotlight.blocked]] as const).map(([label, text]) => <section key={label}><h3>{t(label)}</h3><p><bdi>{statusText(text)}</bdi></p></section>)}
        <section><h3>{t('Recent steps')}</h3>{spotlight.steps.length ? <ol className="call-steps">{spotlight.steps.map(({ label, at }, index) => <li key={index}>{at ? <time>{TIME_FORMATS[locale].format(at)}</time> : null}<span>{statusText(label)}</span></li>)}</ol> : <p>{t('No steps recorded.')}</p>}</section>
        {spotlight.helpers ? <p className="call-context">{t('Helper pictures come from task calls, not a live attendance list.')}</p> : null}
        <div className="zoom-avatar-actions">
          <label className="btn">{t('Import avatar')}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void setAvatar(spotlight.key, file)
          }} /></label>
          {preferences.avatars[spotlight.key] ? <button className="btn" type="button" onClick={() => removeAvatar(spotlight.key)}>{t('Remove avatar')}</button> : null}
          {avatarStatus ? <span role="status">{t(avatarStatus)}</span> : null}
        </div>
      </div>
      <div className="meeting-actions">
        {stop ? <><span>{t('Stop this turn? Session history is kept.')}</span>{stop.error ? <span role="alert">{t(stop.error)}</span> : null}<button className="btn" type="button" disabled={stop.busy} onClick={() => setStop(undefined)}>{t('Cancel')}</button><button className="btn stop-action" type="button" disabled={stop.busy || !spotlight.stop} onClick={() => void stopTurn()}>{t('Stop turn')}</button></> : <>
          <div className="call-spot-nav"><button className="btn call-square" type="button" aria-label={t('Previous participant')} disabled={seats[0]?.key === spot} onClick={() => moveSpot(-1)}>‹</button><button className="btn call-square" type="button" aria-label={t('Next participant')} disabled={seats[seats.length - 1]?.key === spot} onClick={() => moveSpot(1)}>›</button></div>
          {spotlight.open ? <button className="btn" type="button" onClick={spotlight.open}>{t('Open session')}</button> : null}
          {spotlight.stop ? <button className="btn stop-action" type="button" onClick={() => { if (spotlight.stop) setStop({ confirm: spotlight.stop, busy: false }) }}>{t('Stop')}</button> : null}
          {spotlight.state === 'blocked' && (spotlight.answer || onAnswerFallback) ? <button className="btn call-start" type="button" onClick={spotlight.answer ?? onAnswerFallback}>{t('Answer')}</button> : null}
        </>}
      </div>
    </CallDialog> : null}
    {panel === 'recap' ? <CallDialog title={t('Zoom recap')} close={() => { video.current?.abort(); setPanel(undefined) }} locale={locale}>
      <div className="call-recap"><p>{summary.join(' · ')}</p><ul>{recap.map((line) => <li key={line.key}><bdi>{line.title}</bdi><span><bdi>{line.text}</bdi></span></li>)}</ul><p className="call-context">{t('Done today counts sessions with a recorded reply since midnight. Zoom does not send prompts.')}</p>
        {copyStatus === 'Select and copy the recap.' ? <textarea ref={notes} readOnly value={recapText} aria-label={t('Zoom recap')} /> : null}
        <p role="status">{copyStatus ? t(copyStatus) : null}</p><button className="btn" type="button" onClick={() => void copyRecap()}>{t('Copy recap')}</button>
        <button className="btn" type="button" disabled={!recap.length || !supportsZoomExport()} onClick={() => void exportVideo()}>{t(exporting ? 'Cancel export' : 'Export video')}</button>
        <p className="call-context">{t('Video includes captions and generated audio, not session names, custom pictures, shared output, or radio.')}</p>
        {exportStatus ? <p role="status">{t(exportStatus)}</p> : null}
      </div>
    </CallDialog> : null}
    {panel === 'settings' ? <CallDialog title={t('Zoom settings')} close={() => setPanel(undefined)} locale={locale}>
      <ZoomSettings preferences={preferences} change={(patch) => {
        if (patch.station !== undefined) { setRadioError(false); setRadioArmed(Boolean(patch.station)) }
        onPreferences(patch)
      }} locale={locale} />
      <div className="meeting-actions"><button className="btn" type="button" onClick={() => openPanel('keys')}>{t('Keyboard shortcuts')}</button></div>
    </CallDialog> : null}
    {panel === 'keys' ? <CallDialog title={t('Keyboard shortcuts')} close={() => setPanel(undefined)} locale={locale}>
      <dl className="zoom-keys">{SHORTCUTS.map(([key, description]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{t(description)}</dd></div>)}</dl>
    </CallDialog> : null}
  </div>
}

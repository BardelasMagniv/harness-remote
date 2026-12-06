import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type MessagePage } from '../api'
import { stopNativeSession } from '../native-session-stop'
import { homeActivity } from './home-data'
import type { LkHomeData } from './home-dashboard'
import { StandupCall, type StandupSeat } from './standup-call'
import { collectStandupEvidence, type StandupEvidence } from './standup-evidence'
import { zoomCopy } from './zoom-copy'
import { lastZoom, loadZoomPreferences, rememberZoom, saveZoomPreferences, type ZoomPreferences } from './zoom-preferences'

const DAY_MS = 86_400_000
const POLL_MS = 15_000

function displayTitle(title: string, tag?: string) {
  const parts = title.split(/\s*·\s*/).filter((part) => !/^job-[a-f\d]{8,}$/i.test(part.trim()))
  if (tag && /^cto$/i.test(parts[0]?.trim())) {
    parts.shift()
    if (/^(?:code|ops|coding)$/i.test(parts[0]?.trim())) parts.shift()
  }
  return parts.join(' · ').replace(/\s*·?\s*#[a-f\d]{6,}$/i, '').trim()
}

function displayModel(id?: string) {
  if (!id) return 'Model not reported'
  const claude = /^(?:anthropic\/)?claude-(opus|sonnet|haiku)-(\d+)[.-](\d+)(?:-(?:\d{8}|latest))?$/i.exec(id)
  if (claude) {
    const [, family, major, minor] = claude
    return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${major}.${minor}`
  }
  const gpt = /^(?:openai(?:-codex)?\/)?gpt-(\d+(?:\.\d+)?)(?:-(sol|terra|luna))?$/i.exec(id)
  if (gpt) {
    const [, version, name] = gpt
    return `GPT-${version}${name ? ` ${name[0].toUpperCase()}${name.slice(1)}` : ''}`
  }
  return id
}

export function LkStandup({ home, openNeedsYou }: { home: LkHomeData; openNeedsYou: () => void }) {
  const latest = useRef(home)
  latest.current = home
  const inFlight = useRef(new Map<string, Promise<MessagePage>>())
  const cache = useRef<{ day: string; evidence: StandupEvidence } | undefined>(undefined)
  const [snapshot, setSnapshot] = useState<StandupEvidence>()
  const [loadError, setLoadError] = useState(false)
  const [previousRound, setPreviousRound] = useState(lastZoom)
  const [period, setPeriod] = useState<{ days: number; since?: number }>(() => {
    const since = lastZoom()
    return { days: 1, since }
  })
  const [preferences, setPreferences] = useState(loadZoomPreferences)
  const locale = preferences.locale === 'device' ? navigator.language.toLowerCase().startsWith('he') ? 'he' : 'en' : preferences.locale
  const t = zoomCopy(locale)
  const complete = useCallback((at: number) => { rememberZoom(at); setPreviousRound(at) }, [])
  const changePreferences = (patch: Partial<ZoomPreferences>) => setPreferences((value) => ({ ...value, ...patch }))
  useEffect(() => { saveZoomPreferences(preferences) }, [preferences])
  const [refresh, setRefresh] = useState(0)
  const machines = new Map(home.machines.map((machine) => [machine.key, machine] as const))
  // One paired daemon can be ready while the global machine/session discovery is still running.
  const waitingForDiscovery = home.loading && !home.chats.some(({ disabled, target, connectionKey }) => target && !disabled && machines.get(connectionKey)?.state === 'online')
  const connection = JSON.stringify(home.machines.map(({ key, state }) => [key, state]))
  const stateKey = JSON.stringify(home.chats.filter((chat) => chat.working || chat.attention).map(({ key, connectionKey, working, attention }) => [key, connectionKey, working, attention]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
  useEffect(() => {
    if (waitingForDiscovery) return
    const cancel = new AbortController()
    let next = 0, reading = false
    async function read() {
      if (cancel.signal.aborted || reading) return
      window.clearTimeout(next)
      if (document.hidden) return
      reading = true
      setLoadError(false)
      try {
        const until = Date.now(), daysKey = new Date(until).toDateString()
        await collectStandupEvidence({
          ...latest.current, since: period.since ?? until - period.days * DAY_MS, until, signal: cancel.signal,
          previous: cache.current?.day === daysKey ? cache.current.evidence : undefined,
          inFlight: inFlight.current,
          publish: (evidence) => { cache.current = { day: daysKey, evidence }; setSnapshot(evidence) },
        })
      } catch {
        if (!cancel.signal.aborted) setLoadError(true)
      } finally {
        reading = false
        if (!cancel.signal.aborted) next = window.setTimeout(() => void read(), POLL_MS)
      }
    }
    const resume = () => { if (!document.hidden) void read() }
    document.addEventListener('visibilitychange', resume)
    void read()
    return () => {
      cancel.abort()
      window.clearTimeout(next)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [waitingForDiscovery, connection, stateKey, period, refresh])

  const byKey = new Map(home.chats.map((chat) => [chat.key, chat] as const))
  const requests = new Map(home.requests.filter((request) => request.chatKey && !request.disabled && !request.outcome).map((request) => [request.chatKey, request] as const))
  const seats: StandupSeat[] = snapshot?.seats.map(({ chat, update, model }) => {
    const current = byKey.get(chat.key)
    const target = current?.target
    const request = requests.get(chat.key)
    const token = update.token
    const open = current?.disabled ? undefined : current?.open
    return {
      ...update, key: chat.key, title: displayTitle(current?.title ?? chat.title, chat.tag) || t('Untitled session'),
      context: [machines.get(chat.connectionKey)?.name, chat.tag].filter(Boolean).join(' · '),
      model: t(displayModel(model || chat.target?.model?.modelID)), open, answer: request ? request.open : undefined,
      stop: current?.working && !current.disabled && !current.attention && target?.canStop && token && chat.connectionKey === current.connectionKey ? async () => {
        const live = () => latest.current.chats.find((item) => item.key === chat.key && item.connectionKey === chat.connectionKey)
        const state = live()
        if (!state?.working || state.attention || state.disabled || !state.target?.canStop) throw new Error('This turn is no longer current.')
        const currentTail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, true, true)
        const confirmed = live()
        if (!confirmed?.working || confirmed.attention || confirmed.disabled || !confirmed.target?.canStop || homeActivity(currentTail.messages, true).operationToken !== token) {
          throw new Error('This session has moved to another turn. Open it to check its status.')
        }
        const result = await stopNativeSession(target, token)
        if (result.status !== 'accepted') throw new Error('Stop delivery is not confirmed. Check the session before trying again.')
        setRefresh((value) => value + 1)
      } : undefined,
    }
  }) ?? []
  const unavailable = snapshot ? snapshot.total - snapshot.connected : 0
  const missing = snapshot?.seats.filter(({ update }) => !update.available).length ?? 0
  const notice = loadError ? t('Could not read all session activity. Try Refresh.') : snapshot ? [
    snapshot.pending ? t('Reading recent steps…') : '',
    unavailable ? t(unavailable === 1 ? '{n} connection unavailable.' : '{n} connections unavailable.', unavailable) : '',
    !snapshot.pending && missing ? t(missing === 1 ? '{n} session has no readable history.' : '{n} sessions have no readable history.', missing) : '',
    snapshot.limited ? t('Showing up to 12 recent idle sessions per connection.') : '',
  ].filter(Boolean).join(' ') : t('Reading session activity…')
  return <StandupCall seats={seats} notice={notice} onAnswerFallback={openNeedsYou} preferences={preferences} onPreferences={changePreferences} locale={locale} onRoundComplete={complete} toolbar={<>
    <label>{t('Period')} <select value={period.since ? 'last' : period.days} onChange={(event) => {
      setSnapshot(undefined); cache.current = undefined
      setPeriod(event.target.value === 'last' ? { days: 1, since: previousRound } : { days: Number(event.target.value) })
    }}>{previousRound ? <option value="last">{t('Since last Zoom')}</option> : null}<option value={1}>{t('Last 24 hours')}</option><option value={7}>{t('Last 7 days')}</option></select></label>
    <button className="btn" type="button" onClick={() => { cache.current = undefined; setRefresh((value) => value + 1) }}>{t('Refresh')}</button>
  </>} />
}

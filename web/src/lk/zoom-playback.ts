export type ZoomLanguage = 'auto' | 'en' | 'he'
export type SpeechLanguage = 'en-US' | 'he-IL'
export type ZoomEngine = 'device' | 'kokoro' | 'supertonic' | 'babble'
export type ZoomLine = { key: string; text: string; title?: string; localized?: Readonly<Record<'en' | 'he', string>>; at?: number; screen?: string; diff?: boolean; highlight?: boolean }
export type ZoomVoice = { id: string; language: string }
export type ZoomAudio = { muted: boolean; rate: number; volume: number; language: ZoomLanguage; engine?: ZoomEngine }
export type ZoomSpeechOptions = { voice: string; language: SpeechLanguage; rate: number; volume: number; engine?: Exclude<ZoomEngine, 'device'>; key?: string }
export type ZoomSpeechEvents = { start(): void; done(): void; unavailable(): void }
export type ZoomSpeak = (text: string, options: ZoomSpeechOptions, events: ZoomSpeechEvents) => () => void
export type ZoomPlaybackState = {
  order: readonly ZoomLine[]; active?: ZoomLine; index: number; running: boolean; speaking: boolean; unavailable: boolean; finished: boolean
}

export function zoomLanguage(text: string, preference: ZoomLanguage): SpeechLanguage {
  return preference === 'he' || (preference === 'auto' && /[\u05D0-\u05EA]/.test(text)) ? 'he-IL' : 'en-US'
}

function lineText(line: ZoomLine, language: ZoomLanguage) {
  return language === 'auto' ? line.text : line.localized?.[language] ?? line.text
}

export function zoomHash(key: string) {
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619)
  return hash >>> 0
}

export function assignZoomVoices(lines: readonly ZoomLine[], voices: readonly ZoomVoice[], preference: ZoomLanguage) {
  const result = new Map<string, string>()
  for (const language of ['en-US', 'he-IL'] as const) {
    const pool = [...new Set(voices.filter((voice) => voice.language.toLowerCase().split(/[-_]/, 1)[0] === language.slice(0, 2)).map(({ id }) => id))].sort()
    if (!pool.length) continue
    const remaining = new Set(pool)
    const ordered = lines.filter((line) => zoomLanguage(lineText(line, preference), preference) === language).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    const used = new Set<string>()
    for (const line of ordered) {
      if (used.has(line.key)) continue
      used.add(line.key)
      const seed = zoomHash(line.key) % pool.length
      let choice = pool[seed]
      for (let probe = 0; probe < pool.length && remaining.size; probe++) {
        choice = pool[(seed + probe) % pool.length]
        if (remaining.has(choice)) break
      }
      remaining.delete(choice)
      result.set(line.key, choice)
    }
  }
  return result
}

export function createZoomPlayback({ speak, publish, schedule = (fn, ms) => {
  const id = setTimeout(fn, ms)
  return () => clearTimeout(id)
} }: { speak: ZoomSpeak; publish(state: ZoomPlaybackState): void; schedule?: (fn: () => void, ms: number) => () => void }) {
  let order: readonly ZoomLine[] = [], voices: readonly ZoomVoice[] = []
  let index = 0, running = false, speaking = false, unavailable = false, generation = 0
  let audio: ZoomAudio = { muted: false, volume: 1, rate: 1, language: 'auto' }
  let assigned = new Map<string, string>()
  let stopSpeech: (() => void) | undefined, stopClock: (() => void) | undefined
  const update = () => {
    const line = order[index]
    const active = line && { ...line, text: lineText(line, audio.language) }
    publish({ order, active, index, running, speaking, unavailable, finished: order.length > 0 && index === order.length })
  }
  function clear() {
    generation++
    stopClock?.(); stopClock = undefined
    stopSpeech?.(); stopSpeech = undefined
    speaking = false
  }
  function play() {
    clear()
    const line = order[index]
    if (!line) running = false
    unavailable = false
    update()
    if (!running || !line) return
    const text = lineText(line, audio.language)
    const current = generation
    const next = () => { if (current === generation) { index++; play() } }
    const captionOnly = (missing: boolean) => {
      if (current !== generation) return
      clear()
      unavailable = missing
      update()
      const caption = generation
      stopClock = schedule(() => { if (caption === generation) { index++; play() } }, Math.max(2_000, Math.min(5_000, 850 + text.length * 42)) / audio.rate)
    }
    if (audio.muted || audio.volume === 0) { captionOnly(false); return }
    const voice = assigned.get(line.key) ?? ''
    const engine = audio.engine && audio.engine !== 'device' ? audio.engine : undefined
    if (!voice && !engine) { captionOnly(true); return }
    const options = { voice, language: zoomLanguage(text, audio.language), volume: audio.volume, rate: audio.rate }
    stopClock = schedule(() => captionOnly(true), engine ? 12_000 : 4_000)
    try {
      const cancel = speak(text, engine ? { ...options, engine, key: line.key } : options, {
        start() {
          if (current !== generation) return
          stopClock?.()
          stopClock = schedule(() => captionOnly(true), 30_000)
          speaking = true
          update()
        },
        done: next,
        unavailable: () => captionOnly(true),
      })
      if (current === generation) stopSpeech = cancel
      else cancel()
    } catch { captionOnly(true) }
  }
  return {
    start(lines: readonly ZoomLine[], catalog: readonly ZoomVoice[]) {
      order = lines; voices = catalog; index = 0; running = lines.length > 0
      assigned = assignZoomVoices(order, voices, audio.language)
      play()
    },
    configure(changes: Partial<ZoomAudio>) {
      const next = { ...audio, ...changes }
      if (next.muted === audio.muted && next.volume === audio.volume && next.rate === audio.rate && next.language === audio.language && next.engine === audio.engine) return
      if (next.language !== audio.language) assigned = assignZoomVoices(order, voices, next.language)
      audio = next
      if (running) play()
      else if (order[index]) update()
    },
    pause() { if (running) { running = false; play() } },
    resume() { if (!running && order[index]) { running = true; play() } },
    next() { if (order[index]) { index++; play() } },
    seek(to: number) { if (order.length) { index = Math.max(0, Math.min(order.length - 1, to)); play() } },
    end() { clear(); order = []; index = 0; running = false; unavailable = false; update() },
    dispose: clear,
  }
}

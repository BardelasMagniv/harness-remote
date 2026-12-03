import { speakZoomLine } from './voice-device'
import { zoomHash, type ZoomSpeak } from './zoom-playback'
import { ZOOM_STATIONS } from './zoom-preferences'

export const ZOOM_TTS = 'https://ax42.tail833b45.ts.net:8452/v1/tts'

export async function getNaturalLine(context: BaseAudioContext, engine: 'kokoro' | 'supertonic', text: string, key: string, signal: AbortSignal) {
  if (/[\u0590-\u05ff]/.test(text)) throw new Error('This model does not speak Hebrew.')
  const result = await fetch(ZOOM_TTS, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine, slot: zoomHash(key) % 8, text }), credentials: 'omit', signal })
  if (!result.ok || result.headers.get('content-type') !== 'audio/wav') throw new Error('Natural voice unavailable.')
  return context.decodeAudioData(await result.arrayBuffer())
}

// Letter blips and sentence melody from the original Animal Crossing voice. Pure PCM lets
// both live playback and local video export use the same voice without microphone capture.
export function babbleLine(context: BaseAudioContext, text: string, key: string): AudioBuffer {
  const letters = [...text.trim()].slice(0, 100)
  const step = 0.062, pitch = 166 + (zoomHash(key) % 9) * 25, sampleRate = 24_000
  const result = context.createBuffer(1, Math.ceil((letters.length + 1) * step * sampleRate), sampleRate)
  const audio = result.getChannelData(0), cells = Math.floor(step * sampleRate)
  const question = text.endsWith('?')
  for (let i = 0; i < letters.length; i++) {
    if (!/[\p{L}\p{N}]/u.test(letters[i])) continue
    const code = letters[i].codePointAt(0) ?? 0
    const note = pitch * 2 ** ((code % 7 - 3) / 10) * (question ? 0.93 + i / letters.length * 0.27 : 1.1 - i / letters.length * 0.23)
    const phase = 2 * Math.PI * note / sampleRate
    for (let j = 0; j < cells; j++) {
      const envelope = Math.sin(Math.PI * j / cells) ** 2
      audio[i * cells + j] = (Math.sin(j * phase) + 0.28 * Math.sin(j * phase * 2.01)) * envelope * 0.22
    }
  }
  return result
}

export function createZoomSpeech() {
  let context: AudioContext | undefined
  function prime() {
    try { context ??= new AudioContext(); void context.resume().catch(() => undefined) } catch { /* Platform TTS remains usable. */ }
  }
  const speak: ZoomSpeak = (text, options, events) => {
    if (!options.engine) return speakZoomLine(text, options, events)
    const { engine, key = 'zoom' } = options
    const request = new AbortController()
    let source: AudioBufferSourceNode | undefined, device: (() => void) | undefined
    const run = async () => {
      try {
        const current = context
        if (!current || options.language === 'he-IL' && engine !== 'babble') throw new Error('Natural voice unavailable.')
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(6_000)])
        const audio = engine === 'babble' ? babbleLine(current, text, key) : await getNaturalLine(current, engine, text, key, signal)
        request.signal.throwIfAborted()
        if (current.state !== 'running') throw new Error('Web Audio is not enabled.')
        source = current.createBufferSource()
        source.buffer = audio
        source.playbackRate.value = options.rate
        const gain = current.createGain(); gain.gain.value = options.volume
        source.connect(gain).connect(current.destination)
        source.onended = () => { gain.disconnect(); if (!request.signal.aborted) events.done() }
        source.start()
        events.start()
      } catch {
        if (request.signal.aborted) return
        if (options.voice) device = speakZoomLine(text, options, events)
        else events.unavailable()
      }
    }
    queueMicrotask(() => void run())
    return () => { request.abort(); device?.(); if (source) { try { source.stop() } catch { /* Already ended. */ } } }
  }
  return { prime, speak, close() { void context?.close().catch(() => undefined); context = undefined } }
}

export function createZoomRadio(onError: (error: boolean) => void) {
  let player: HTMLAudioElement | undefined
  let station = ''
  const stop = () => {
    if (!player || !station) return
    station = ''; player.pause(); player.removeAttribute('src'); player.load()
  }
  return {
    stop,
    update(next: string, volume: number, ducked: boolean) {
      if (!volume || !ZOOM_STATIONS.some(([id]) => id === next)) { stop(); return }
      if (!player) {
        player = new Audio()
        player.preload = 'none'
        player.onplaying = () => onError(false)
        player.onerror = () => { if (station) onError(true) }
      }
      player.volume = volume * (ducked ? 0.18 : 1)
      if (station === next) return
      station = next; player.src = `https://icecast.radiofrance.fr/${next}-midfi.mp3`
      void player.play().catch(() => { if (station === next) onError(true) })
    },
  }
}

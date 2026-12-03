import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core"
import { replySpeechLanguage, splitSpeechText } from "./voice-text.ts"
import { createVoiceActivity } from "./voice-activity.ts"
import type { ZoomSpeak, ZoomVoice } from "./zoom-playback.ts"

export const VOICE_ORIGIN = "https://ax42.tail833b45.ts.net:8447"
export type VoiceLanguage = "en-US" | "he-IL"

const nativeVoice = registerPlugin<{
  microphone(): Promise<void>
  prepareOfflineLanguage(input: { language: VoiceLanguage }): Promise<{ status: "ready" | "scheduled" }>
  dictate(input: { id: string; language: VoiceLanguage }): Promise<{ text: string }>
  endDictation(input: { id: string }): Promise<void>
  renewDictation(input: { id: string }): Promise<void>
  listVoices(): Promise<{ voices: ZoomVoice[] }>
  saveZoomVideo(input: { format: "mp4" | "webm"; base64: string }): Promise<{ saved: boolean }>
  speak(input: { chunks: string[]; language: VoiceLanguage; id?: string; voice?: string; rate?: number; volume?: number }): Promise<void>
  stopSpeaking(input?: { id: string }): Promise<void>
  addListener(event: "speechStarted", callback: (event: { id: string }) => void): Promise<PluginListenerHandle>
}>("LkVoice")

const android = Capacitor.getPlatform() === "android"
let finishBrowserSpeech: (() => void) | undefined

export async function saveAndroidZoomVideo(format: "mp4" | "webm", base64: string) {
  return (await nativeVoice.saveZoomVideo({ format, base64 })).saved
}

const webSpeech = () => typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance === "function" ? speechSynthesis : undefined

export async function listZoomVoices(signal: AbortSignal): Promise<ZoomVoice[]> {
  if (signal.aborted) return []
  const engine = android ? undefined : webSpeech()
  const read = () => engine?.getVoices().filter((voice) => voice.localService).map((voice) => ({ id: voice.voiceURI, language: voice.lang })) ?? []
  if (!android && (!engine || engine.getVoices().length)) return read()
  return new Promise((resolve) => {
    function finish(voices: ZoomVoice[]) {
      signal.removeEventListener("abort", abort)
      engine?.removeEventListener("voiceschanged", changed)
      resolve(voices)
    }
    const abort = () => finish([])
    const changed = () => { if (engine?.getVoices().length) finish(read()) }
    signal.addEventListener("abort", abort, { once: true })
    if (android) void nativeVoice.listVoices().then((result) => finish(result.voices), abort)
    else engine?.addEventListener("voiceschanged", changed)
    changed()
  })
}

export const speakZoomLine: ZoomSpeak = (text, options, events) => {
  if (android) {
    const id = crypto.randomUUID()
    let current = true, submitted = false
    let listener: PluginListenerHandle | undefined
    void (async () => {
      try {
        listener = await nativeVoice.addListener("speechStarted", (event) => { if (current && event.id === id) events.start() })
        if (!current) return
        submitted = true
        await nativeVoice.speak({ ...options, id, chunks: [text] })
        if (current) { current = false; events.done() }
      } catch {
        if (current) { current = false; events.unavailable() }
      } finally { void listener?.remove().catch(() => undefined) }
    })()
    return () => {
      if (!current) return
      current = false
      if (submitted) void nativeVoice.stopSpeaking({ id }).catch(() => undefined)
    }
  }
  const engine = webSpeech()
  const voice = engine?.getVoices().find((item) => item.localService && item.voiceURI === options.voice)
  if (!engine || !voice) { queueMicrotask(events.unavailable); return () => {} }
  const line = new SpeechSynthesisUtterance(text)
  line.voice = voice
  line.lang = voice.lang
  line.rate = options.rate
  line.volume = options.volume
  let current = true
  line.onstart = () => { if (current) events.start() }
  line.onend = () => { if (current) { current = false; events.done() } }
  line.onerror = () => { if (current) { current = false; events.unavailable() } }
  engine.speak(line)
  return () => { if (current) { current = false; engine.cancel() } }
}

export async function prepareOfflineLanguage(language: VoiceLanguage) {
  return nativeVoice.prepareOfflineLanguage({ language })
}

export async function speakReply(text: string) {
  const language = replySpeechLanguage(text)
  const chunks = splitSpeechText(text).slice(0, 40)
  if (!chunks.length) return
  if (android) return nativeVoice.speak({ chunks, language })
  if (!("speechSynthesis" in window)) throw new Error("Read-aloud is unavailable on this device.")
  stopReplySpeech()
  const voices = speechSynthesis.getVoices()
  const voice = voices.find((item) => item.localService && item.lang.toLowerCase() === language.toLowerCase())
    ?? voices.find((item) => item.localService && item.lang.toLowerCase().startsWith(language.slice(0, 2)))
  if (!voice) throw new Error(`Install an ${language === "he-IL" ? "offline Hebrew" : "offline English"} voice in device settings.`)
  const selectedVoice = voice
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  finishBrowserSpeech = resolve
  let index = 0
  function next() {
    if (finishBrowserSpeech !== resolve) return
    const chunk = chunks[index++]
    if (!chunk) { finishBrowserSpeech = undefined; resolve(); return }
    const line = new SpeechSynthesisUtterance(chunk)
    line.lang = language
    line.voice = selectedVoice
    line.onend = next
    line.onerror = () => {
      if (finishBrowserSpeech !== resolve) return
      finishBrowserSpeech = undefined
      reject(new Error("The device could not read this reply."))
    }
    speechSynthesis.speak(line)
  }
  next()
  return promise
}

export function stopReplySpeech() {
  if (android) void nativeVoice.stopSpeaking().catch(() => undefined)
  else if ("speechSynthesis" in window) {
    const finish = finishBrowserSpeech
    finishBrowserSpeech = undefined
    window.speechSynthesis.cancel()
    finish?.()
  }
}

export type Dictation = { finish: (cancel: boolean) => void; text: Promise<string> }

async function requestMicrophone(signal: AbortSignal) {
  signal.throwIfAborted()
  if (android) {
    await nativeVoice.microphone()
    signal.throwIfAborted()
  }
}

export async function startDictation(language: VoiceLanguage, signal: AbortSignal): Promise<Dictation> {
  await requestMicrophone(signal)
  return recordWhisper(language, signal, false)
}

/** Remember an unavailable pack only for this call; the next call can try offline again. */
export function createLiveListener() {
  let useWhisper = !android
  let id: string | undefined
  let heartbeat: number | undefined
  const close = () => {
    if (id === undefined) return
    window.clearInterval(heartbeat)
    const closing = id
    id = undefined
    void nativeVoice.endDictation({ id: closing }).catch(() => undefined)
  }
  const listen = async (language: VoiceLanguage, signal: AbortSignal, onLevel?: (level: number) => void): Promise<string> => {
    await requestMicrophone(signal)
    signal.throwIfAborted()
    if (!useWhisper) {
      if (id === undefined) {
        const current = id = crypto.randomUUID()
        // Keep the native lease only while this Live call still owns the recognizer.
        heartbeat = window.setInterval(() => {
          void nativeVoice.renewDictation({ id: current }).catch(() => undefined)
        }, 2_000)
      }
      signal.addEventListener("abort", close, { once: true })
      try {
        const { text } = await nativeVoice.dictate({ id, language })
        signal.throwIfAborted()
        return text
      } catch (error) {
        close()
        signal.throwIfAborted()
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "OFFLINE_RECOGNITION_UNAVAILABLE") throw error
        useWhisper = true
      } finally {
        signal.removeEventListener("abort", close)
      }
    }
    return (await recordWhisper("auto", signal, true, onLevel)).text
  }
  return { listen, close }
}

async function recordWhisper(language: VoiceLanguage | "auto", signal: AbortSignal, handsFree: boolean, onLevel?: (level: number) => void): Promise<Dictation> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("Microphone recording is unavailable on this device.")
  const mime = "audio/webm;codecs=opus"
  if (!MediaRecorder.isTypeSupported(mime)) throw new Error("This device cannot record WebM/Opus audio.")
  const stream = await getVoiceInput(signal)
  const closeMedia = () => stream.getTracks().forEach((track) => track.stop())
  let recorder: MediaRecorder
  try { signal.throwIfAborted(); recorder = new MediaRecorder(stream, { mimeType: mime }) } catch (error) { closeMedia(); throw error }
  const chunks: Blob[] = []
  let discarded = false
  const finish = (cancel: boolean) => {
    discarded ||= cancel
    if (recorder.state !== "inactive") recorder.stop()
    closeMedia()
  }
  const cancel = () => finish(true)
  signal.addEventListener("abort", cancel, { once: true })
  const { promise: text, resolve, reject } = Promise.withResolvers<string>()
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
  recorder.onerror = () => { finish(true); reject(new Error("Recording failed. Try again.")) }
  recorder.onstop = () => {
    if (discarded || signal.aborted || !chunks.length) { resolve(""); return }
    const audio = new Blob(chunks, { type: mime })
    void transcribe(audio, language, signal).then(resolve, reject)
  }
  try { recorder.start() } catch (error) { closeMedia(); reject(error) }
  let monitor: (() => void) | undefined
  let spoke = false
  let initialSilence = 0
  if (handsFree) {
    initialSilence = window.setTimeout(() => { if (!spoke) finish(true) }, 20_000)
    try {
      monitor = observeSpeech(stream, (phase) => {
        if (phase === "started") { spoke = true; window.clearTimeout(initialSilence) }
        if (phase === "ended") finish(false)
      }, onLevel)
    } catch (error) { finish(true); void text.catch(() => undefined); throw error }
  }
  const timeout = window.setTimeout(() => finish(handsFree && !spoke), 60_000)
  return { finish, text: text.finally(() => {
    monitor?.()
    window.clearTimeout(timeout)
    window.clearTimeout(initialSilence)
    signal.removeEventListener("abort", cancel)
  }) }
}

async function getVoiceInput(signal: AbortSignal): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone recording is unavailable on this device.")
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  if (signal.aborted) {
    stream.getTracks().forEach((track) => track.stop())
    signal.throwIfAborted()
  }
  return stream
}

function observeSpeech(stream: MediaStream, onSpeech: (phase: "started" | "ended") => void, onLevel?: (level: number) => void): () => void {
  const context = new AudioContext()
  const input = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  input.connect(analyser)
  void context.resume().catch(() => undefined)
  const windowData = new Float32Array(analyser.fftSize)
  const classify = createVoiceActivity()
  const interval = window.setInterval(() => {
    analyser.getFloatTimeDomainData(windowData)
    let total = 0
    for (const value of windowData) total += value * value
    const rms = Math.sqrt(total / windowData.length)
    onLevel?.(Math.min(1, rms * 8))
    const phase = classify(rms, performance.now())
    if (phase) onSpeech(phase)
  }, 40)
  return () => {
    window.clearInterval(interval)
    void context.close().catch(() => undefined)
    onLevel?.(0)
  }
}

export async function stopWhenUserSpeaks(signal: AbortSignal, onLevel?: (level: number) => void): Promise<void> {
  const stream = await getVoiceInput(signal)
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop())
  if (stream.getAudioTracks()[0]?.getSettings().echoCancellation !== true) { stopTracks(); return }
  let stopMonitor: (() => void) | undefined
  const stop = () => { stopTracks(); stopMonitor?.() }
  try {
    const barrier = performance.now() + 180
    stopMonitor = observeSpeech(stream, (phase) => {
      if (phase === "started" && performance.now() >= barrier && !signal.aborted) stopReplySpeech()
    }, onLevel)
    signal.addEventListener("abort", stop, { once: true })
  } catch (error) { stop(); throw error }
}

async function transcribe(audio: Blob, language: VoiceLanguage | "auto", signal: AbortSignal): Promise<string> {
  const lang = language === "auto" ? "auto" : language === "he-IL" ? "he" : "en"
  const response = await fetch(`${VOICE_ORIGIN}/v1/stt?lang=${lang}`, {
    method: "POST", headers: { "Content-Type": audio.type }, body: audio,
    signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]), credentials: "omit"
  }).catch((error: unknown) => {
    if (signal.aborted) throw error
    throw new Error("Could not reach the transcription server. Check Tailscale and try again.")
  })
  if (!response.ok) throw new Error("Dictation could not transcribe the recording. Try again.")
  const result: unknown = await response.json()
  if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") throw new Error("Dictation returned no readable text.")
  return result.text
}

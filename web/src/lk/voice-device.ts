import { Capacitor, registerPlugin } from "@capacitor/core"
import { replySpeechLanguage, splitSpeechText } from "./voice-text"

export const VOICE_ORIGIN = "https://ax42.tail833b45.ts.net:8447"
export type VoiceLanguage = "en-US" | "he-IL"

const nativeVoice = registerPlugin<{
  microphone(): Promise<void>
  dictate(input: { id: string; language: VoiceLanguage }): Promise<{ text: string }>
  endDictation(input: { id: string; cancel: boolean }): Promise<void>
  speak(input: { chunks: string[]; language: VoiceLanguage }): Promise<void>
  stopSpeaking(): Promise<void>
}>("LkVoice")

const android = () => Capacitor.getPlatform() === "android"
export async function requestVoiceMicrophone() {
  if (android()) await nativeVoice.microphone()
}

export async function speakReply(text: string) {
  const language = replySpeechLanguage(text)
  const chunks = splitSpeechText(text).slice(0, 40)
  if (!chunks.length) return
  if (android()) return nativeVoice.speak({ chunks, language })
  if (!("speechSynthesis" in window)) throw new Error("Read-aloud is unavailable on this device.")
  window.speechSynthesis.cancel()
  const voices = speechSynthesis.getVoices()
  const voice = voices.find((item) => item.localService && item.lang.toLowerCase() === language.toLowerCase())
    ?? voices.find((item) => item.localService && item.lang.toLowerCase().startsWith(language.slice(0, 2)))
  if (!voice) throw new Error(`Install an ${language === "he-IL" ? "offline Hebrew" : "offline English"} voice in device settings.`)
  for (const chunk of chunks) {
    const line = new SpeechSynthesisUtterance(chunk)
    line.lang = language
    line.voice = voice
    speechSynthesis.speak(line)
  }
}

export function stopReplySpeech() {
  if (android()) void nativeVoice.stopSpeaking().catch(() => undefined)
  else if ("speechSynthesis" in window) window.speechSynthesis.cancel()
}

export type Dictation = { finish: (cancel: boolean) => void; text: Promise<string> }

export async function startDictation(language: VoiceLanguage, signal: AbortSignal): Promise<Dictation> {
  if (android()) {
    await requestVoiceMicrophone()
    signal.throwIfAborted()
    const id = crypto.randomUUID()
    let ended = false
    const finish = (cancel: boolean) => {
      if (ended && !cancel) return
      ended = true
      void nativeVoice.endDictation({ id, cancel }).catch(() => undefined)
    }
    const cancel = () => finish(true)
    signal.addEventListener("abort", cancel, { once: true })
    const text = nativeVoice.dictate({ id, language }).then((response) => response.text)
      .finally(() => signal.removeEventListener("abort", cancel))
    return { text, finish }
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("Microphone recording is unavailable on this device.")
  const mime = "audio/webm;codecs=opus"
  if (!MediaRecorder.isTypeSupported(mime)) throw new Error("This device cannot record WebM/Opus audio.")
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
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
  const timeout = window.setTimeout(() => finish(false), 60_000)
  return { finish, text: text.finally(() => { window.clearTimeout(timeout); signal.removeEventListener("abort", cancel) }) }
}

async function transcribe(audio: Blob, language: VoiceLanguage, signal: AbortSignal): Promise<string> {
  const response = await fetch(`${VOICE_ORIGIN}/v1/stt?lang=${language === "he-IL" ? "he" : "en"}`, {
    method: "POST", headers: { "Content-Type": audio.type }, body: audio,
    signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]), credentials: "omit"
  })
  if (!response.ok) throw new Error("Dictation could not transcribe the recording. Try again.")
  const result: unknown = await response.json()
  if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") throw new Error("Dictation returned no readable text.")
  return result.text
}

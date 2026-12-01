import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useDialogDismiss } from "../useDialogDismiss"
import { VoiceIcon } from "./voice-controls"
import { createLiveListener, speakReply, stopReplySpeech, stopWhenUserSpeaks, type VoiceLanguage } from "./voice-device"
import { voiceMatchesPlayback } from "./voice-live-protocol"

export type LkLiveOptions = { title: string; close: () => void }
type Caption = { role: "user" | "assistant"; text: string }
type Phase = "listening" | "sending" | "working" | "speaking" | "ended"
const labels: Record<Phase, string> = { listening: "Listening", sending: "Sending", working: "Agent working", speaking: "Speaking", ended: "Call ended" }
const waveBars = [0.28, 0.51, 0.72, 0.46, 1, 0.61, 0.83, 0.42, 0.64, 0.35, 0.5, 0.27]

export function LiveVoiceScreen({ title, close, language, send }: LkLiveOptions & {
  language: VoiceLanguage
  send: (prompt: string, signal: AbortSignal, accepted: () => void) => Promise<string>
}) {
  const titleId = useId()
  const dialog = useRef<HTMLElement>(null)
  const wave = useRef<HTMLDivElement>(null)
  const transcriptEnd = useRef<HTMLDivElement>(null)
  const capture = useRef<AbortController | null>(null)
  const resume = useRef<(() => void) | null>(null)
  const mutedRef = useRef(false)
  const actions = useRef({ close, language, send })
  actions.current = { close, language, send }
  const [phase, setPhase] = useState<Phase>("listening")
  const [error, setError] = useState("")
  const [muted, setMuted] = useState(false)
  const [captions, setCaptions] = useState<Caption[]>([])
  useDialogDismiss(dialog, close)

  useLayoutEffect(() => {
    const call = new AbortController()
    const listener = createLiveListener()
    let lastPlayback = ""
    function append(role: Caption["role"], text: string) {
      setCaptions((items) => [...items.slice(-19), { role, text }])
    }
    const level = (value: number) => wave.current?.style.setProperty("--lk-wave", String(value))
    const stopCall = () => {
      if (call.signal.aborted) return
      call.abort()
      capture.current?.abort()
      listener.close()
      stopReplySpeech()
      resume.current?.()
    }
    const closePage = () => { stopCall(); actions.current.close() }
    const closeHidden = () => { if (document.hidden) closePage() }
    document.addEventListener("visibilitychange", closeHidden)
    window.addEventListener("pagehide", closePage)
    stopReplySpeech()
    closeHidden()
    async function run() {
      while (!call.signal.aborted) {
        setPhase("listening")
        if (mutedRef.current) {
          const { promise, resolve } = Promise.withResolvers<void>()
          resume.current = resolve
          await promise
          if (resume.current === resolve) resume.current = null
          if (call.signal.aborted) return
        }
        const hearing = new AbortController()
        capture.current = hearing
        const signal = AbortSignal.any([call.signal, hearing.signal])
        let text = ""
        try {
          text = (await listener.listen(actions.current.language, signal, level)).trim()
        } catch (reason) {
          if (!signal.aborted) throw reason
        } finally {
          if (capture.current === hearing) capture.current = null
          hearing.abort()
        }
        if (signal.aborted && call.signal.aborted) return
        if (!text || mutedRef.current || voiceMatchesPlayback(text, lastPlayback)) { lastPlayback = ""; continue }
        lastPlayback = ""
        append("user", text)
        setPhase("sending")
        const reply = await actions.current.send(text, call.signal, () => { if (!call.signal.aborted) setPhase("working") })
        if (call.signal.aborted) return
        if (!reply) continue
        append("assistant", reply)
        lastPlayback = reply
        setPhase("speaking")
        const monitor = new AbortController()
        capture.current = monitor
        if (!mutedRef.current) void stopWhenUserSpeaks(AbortSignal.any([call.signal, monitor.signal]), level).catch(() => undefined)
        try { await speakReply(reply) }
        finally {
          monitor.abort()
          if (capture.current === monitor) {
            capture.current = null
            level(0)
          }
        }
      }
    }
    void run().catch((reason: unknown) => {
      if (call.signal.aborted) return
      stopCall()
      setError(reason instanceof Error ? reason.message : "Live voice could not continue.")
      setPhase("ended")
    })
    return () => {
      document.removeEventListener("visibilitychange", closeHidden)
      window.removeEventListener("pagehide", closePage)
      stopCall()
    }
  }, [])

  useEffect(() => { transcriptEnd.current?.scrollIntoView({ block: "nearest" }) }, [captions])

  return <div className="lk-live-backdrop">
    <section className="lk-live" ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header><small>Live voice</small><h2 id={titleId}>{title}</h2></header>
      <div className="lk-live-wave" data-phase={phase} aria-hidden="true">{waveBars.map((scale, index) => <i key={index} style={{ height: `${scale * 100}%` }} />)}</div>
      <p className="lk-live-status" role={error ? "alert" : "status"}>{error || (muted && phase === "listening" ? "Microphone muted" : labels[phase])}</p>
      <div className="lk-live-captions" role="log" aria-label="Live captions">
        {captions.map((caption, index) => <p key={index}><strong>{caption.role === "user" ? "You" : "Agent"}</strong>{caption.text}</p>)}
        <div ref={transcriptEnd} />
      </div>
      <footer>
        {phase !== "ended" ? <button type="button" className="lk-live-action" aria-pressed={muted} onClick={() => {
          const next = !mutedRef.current
          mutedRef.current = next
          setMuted(next)
          if (next) capture.current?.abort()
          else resume.current?.()
        }}><VoiceIcon kind="mic" />{muted ? "Unmute" : "Mute"}</button> : null}
        {phase === "speaking" ? <button type="button" className="lk-live-action" onClick={stopReplySpeech}>Interrupt</button> : null}
        <button type="button" className="lk-live-action lk-live-hangup" data-lk-live-dismiss onClick={close}><VoiceIcon kind="call" />{phase === "ended" ? "Back to chat" : "Hang up"}</button>
      </footer>
    </section>
  </div>
}

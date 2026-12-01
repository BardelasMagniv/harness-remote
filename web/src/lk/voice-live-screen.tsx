import { useEffect, useId, useRef, useState } from "react"
import { useDialogDismiss } from "../useDialogDismiss"
import { VoiceIcon } from "./voice-controls"
import { stopReplySpeech } from "./voice-device"
import { liveDelegationRequest, wireRecord } from "./voice-live-protocol"
import { connectLive, type LiveTransport } from "./voice-live-transport"

export type LkLiveOptions = { title: string; close: () => void }

type Caption = { role: "user" | "assistant"; text: string }
const waveBars = [0.28, 0.51, 0.72, 0.46, 1, 0.61, 0.83, 0.42, 0.64, 0.35, 0.5, 0.27]

export function LiveVoiceScreen({ title, close, delegate }: LkLiveOptions & {
  delegate: (prompt: string, signal: AbortSignal) => Promise<string>
}) {
  const titleId = useId()
  const dialog = useRef<HTMLElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const wave = useRef<HTMLDivElement>(null)
  const transcriptEnd = useRef<HTMLDivElement>(null)
  const transport = useRef<LiveTransport | null>(null)
  const currentDelegate = useRef(delegate)
  currentDelegate.current = delegate
  const closeCall = useRef(close)
  closeCall.current = close
  const [status, setStatus] = useState<"connecting" | "live" | "ended">("connecting")
  const [error, setError] = useState("")
  const [muted, setMuted] = useState(false)
  const [delegating, setDelegating] = useState(false)
  const [captions, setCaptions] = useState<Caption[]>([])
  const [partial, setPartial] = useState<Caption | null>(null)
  useDialogDismiss(dialog, close)

  useEffect(() => {
    if (!audio.current) return
    const call = new AbortController()
    const accepted = new Set<string>()
    let active = false
    let waveFrame = 0
    let meter: AudioContext | undefined
    let startTimer = 0
    function fail(message: string) {
      if (call.signal.aborted) return
      call.abort()
      setError(message)
      setStatus("ended")
    }
    stopReplySpeech()
    try {
      meter = new AudioContext()
      void meter.resume().catch(() => undefined)
    } catch { /* Captions and audio do not depend on the meter. */ }
    const closeHidden = () => { if (document.hidden) closeCall.current() }
    document.addEventListener("visibilitychange", closeHidden)
    const closePage = () => closeCall.current()
    window.addEventListener("pagehide", closePage)
    startTimer = window.setTimeout(() => fail("Live did not connect. You can return to the chat and try again."), 35_000)
    void connectLive({
      audio: audio.current, signal: call.signal, onDisconnect: fail,
      onEvent: (event) => {
        if (event.type === "session.started" || event.type === "session.updated") {
          window.clearTimeout(startTimer)
          setStatus("live")
          return
        }
        if (event.type === "error" || event.type === "ended") {
          const detail = wireRecord(event.error)
          const message = event.message ?? detail?.message
          fail(typeof message === "string" ? message : "The Live session ended.")
          return
        }
        const request = liveDelegationRequest(event)
        if (request) {
          if (accepted.has(request.id)) return
          accepted.add(request.id)
          const connection = transport.current
          if (!connection) { fail("The Live session was not ready to open a chat turn."); return }
          const busy = active
          if (!busy) { active = true; setDelegating(true) }
          const result = busy ? Promise.resolve("This chat is still working on the previous voice request. Wait for it before sending another.")
            : currentDelegate.current(request.text, call.signal).catch((reason: unknown) => reason instanceof Error ? reason.message : "The OMP chat could not accept the voice request.")
          void result.then((text) => {
            if (!call.signal.aborted) return connection.context(request.id, text)
          }).catch(() => fail("Live could not deliver the chat’s reply. The reply is still available in the chat.")).finally(() => {
            if (!busy) { active = false; if (!call.signal.aborted) setDelegating(false) }
          })
          return
        }
        if (event.type === "turn.done") {
          const turn = wireRecord(event.turn)
          if ((turn?.role === "user" || turn?.role === "assistant") && typeof turn.transcript === "string" && turn.transcript.trim()) {
            const caption = { role: turn.role, text: turn.transcript } as Caption
            setCaptions((items) => [...items.slice(-19), caption])
          }
          setPartial(null)
        } else if (event.type === "input_transcript.added" || event.type === "output_transcript.added") {
          const item = wireRecord(event.item)
          const role = event.type === "input_transcript.added" ? "user" : "assistant"
          if (typeof item?.text === "string") setPartial({ role, text: item.text })
        }
      }
    }).then((connection) => {
      if (call.signal.aborted) return
      transport.current = connection
      if (!meter || !wave.current) return
      const analyser = meter.createAnalyser()
      const inputAnalyser = meter.createAnalyser()
      const input = meter.createMediaStreamSource(connection.input)
      input.connect(inputAnalyser)
      const samples = new Float32Array(analyser.fftSize)
      const element = wave.current
      let output: MediaStreamAudioSourceNode | undefined
      function level(source: AnalyserNode) {
        source.getFloatTimeDomainData(samples)
        let sum = 0
        for (const sample of samples) sum += sample * sample
        return Math.min(1, Math.sqrt(sum / samples.length) * 6)
      }
      function draw() {
        if (call.signal.aborted) return
        const stream = connection.output()
        if (!output && stream && meter) { output = meter.createMediaStreamSource(stream); output.connect(analyser) }
        element.style.setProperty("--lk-wave", String(Math.max(level(inputAnalyser), output ? level(analyser) : 0)))
        waveFrame = requestAnimationFrame(draw)
      }
      draw()
    }).catch((reason: unknown) => fail(reason instanceof Error ? reason.message : "Live voice could not start."))
    return () => {
      document.removeEventListener("visibilitychange", closeHidden)
      window.removeEventListener("pagehide", closePage)
      window.clearTimeout(startTimer)
      cancelAnimationFrame(waveFrame)
      call.abort()
      transport.current = null
      if (meter) void meter.close().catch(() => undefined)
    }
  }, [])

  useEffect(() => { transcriptEnd.current?.scrollIntoView({ block: "nearest" }) }, [captions, partial])

  return <div className="lk-live-backdrop">
    <section className="lk-live" ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header><small>Live voice</small><h2 id={titleId}>{title}</h2></header>
      <div className="lk-live-wave" ref={wave} aria-hidden="true">{waveBars.map((scale, index) => <i key={index} style={{ height: `${scale * 100}%` }} />)}</div>
      <p className="lk-live-status" role={error ? "alert" : "status"}>{error || (status === "connecting" ? "Connecting…" : delegating ? "Working in this chat…" : muted ? "Microphone muted" : "Listening")}</p>
      <div className="lk-live-captions" role="log" aria-label="Live captions">
        {captions.map((caption, index) => <p key={index}><strong>{caption.role === "user" ? "You" : "Agent"}</strong>{caption.text}</p>)}
        {partial ? <p className="lk-live-partial"><strong>{partial.role === "user" ? "You" : "Agent"}</strong>{partial.text}</p> : null}
        <div ref={transcriptEnd} />
      </div>
      <footer>
        {status !== "ended" ? <button type="button" className="lk-live-action" aria-pressed={muted} disabled={status !== "live"} onClick={() => {
          const next = !muted
          transport.current?.mute(next)
          setMuted(next)
        }}><VoiceIcon kind="mic" />{muted ? "Unmute" : "Mute"}</button> : null}
        <button type="button" className="lk-live-action lk-live-hangup" data-lk-live-dismiss onClick={close}><VoiceIcon kind="call" />{status === "ended" ? "Back to chat" : "Hang up"}</button>
      </footer>
      <audio ref={audio} autoPlay />
    </section>
  </div>
}

import { useEffect, useRef, useState } from "react"
import { startDictation, type Dictation, type VoiceLanguage } from "./voice-device"

type Recording = { abort: AbortController; handle?: Dictation; released: boolean; text?: string }

export function VoiceIcon({ kind }: { kind: "mic" | "speaker" | "call" }) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === "mic" ? <><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6"/></>
      : kind === "speaker" ? <><path d="M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12"/></>
        : <path d="M7 4 4 6c-1.7 4 5 12.8 9.4 14 .8.2 1.8.2 2.4-.4l2.5-2.4a1 1 0 0 0 0-1.4l-3-2.6a1 1 0 0 0-1.3.1l-1.5 1.4a13 13 0 0 1-4.7-5l1.6-1.5a1 1 0 0 0 .1-1.3l-1.7-2.7A1 1 0 0 0 7 4Z"/>}
  </svg>
}

export function DictationControl({ language, disabled, onText }: { language: VoiceLanguage; disabled?: boolean; onText: (text: string) => void }) {
  const recording = useRef<Recording | null>(null)
  const receive = useRef(onText)
  receive.current = onText
  const pointerAt = useRef(-Infinity)
  const [phase, setPhase] = useState<"idle" | "holding" | "processing">("idle")
  const [error, setError] = useState("")
  useEffect(() => () => recording.current?.abort.abort(), [])
  useEffect(() => {
    const cancel = () => {
      if (!document.hidden || !recording.current) return
      recording.current.abort.abort()
      recording.current = null
      setPhase("idle")
    }
    document.addEventListener("visibilitychange", cancel)
    return () => document.removeEventListener("visibilitychange", cancel)
  }, [])

  function deliver(current: Recording) {
    if (recording.current !== current || current.abort.signal.aborted || !current.released || current.text === undefined) return
    recording.current = null
    setPhase("idle")
    if (current.text.trim()) receive.current(current.text)
  }

  function begin() {
    if (disabled || recording.current) return
    const current: Recording = { abort: new AbortController(), released: false }
    recording.current = current
    setError("")
    setPhase("holding")
    void startDictation(language, current.abort.signal).then(async (handle) => {
      current.handle = handle
      if (current.released) handle.finish(false)
      current.text = await handle.text
      deliver(current)
    }).catch((reason: unknown) => {
      if (recording.current !== current || current.abort.signal.aborted) return
      recording.current = null
      setPhase("idle")
      setError(reason instanceof Error ? reason.message : "Dictation is unavailable. You can still type.")
    })
  }

  function end(cancel = false) {
    const current = recording.current
    if (!current || current.released) return
    current.released = true
    if (cancel) {
      recording.current = null
      current.abort.abort()
      setPhase("idle")
      return
    }
    setPhase("processing")
    current.handle?.finish(false)
    deliver(current)
  }

  return <>
    <button className="uw-button lk-voice-mic" type="button" disabled={disabled || phase === "processing"}
      aria-label={phase === "holding" ? "Finish dictation" : "Hold to dictate"} aria-pressed={phase === "holding"}
      title="Hold to dictate" onPointerDown={(event) => {
        if (event.button !== 0) return
        pointerAt.current = performance.now()
        event.currentTarget.setPointerCapture(event.pointerId)
        begin()
      }} onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) end() }}
      onPointerCancel={() => end(true)} onLostPointerCapture={() => end()}
      onContextMenu={(event) => event.preventDefault()} onClick={(event) => {
        if (event.detail || performance.now() - pointerAt.current < 400) return
        if (recording.current) end(); else begin()
      }}><VoiceIcon kind="mic" /></button>
    {phase !== "idle" || error ? <span className="lk-voice-status" role={error ? "alert" : "status"}>{error || (phase === "holding" ? "Listening…" : "Transcribing…")}</span> : null}
  </>
}

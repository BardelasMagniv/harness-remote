import { useId, useState } from "react"
import { LkSheet } from "./chat-shell"
import { delayMinutes, scheduledCountdown } from "./scheduled-prompt-time"

const minutes = [5, 10, 15, 30] as const

export function ScheduledPromptSheet({ original, dueAt, delivery, save, close }: {
  original: string
  dueAt?: number
  delivery: "queue" | "steer"
  save: (text: string, delayMinutes: number | null) => Promise<void>
  close: () => void
}) {
  const field = useId()
  const [delay, setDelay] = useState<string>(dueAt === undefined ? "5" : "keep")
  const [custom, setCustom] = useState("")
  const [text, setText] = useState(original)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const value = delayMinutes(delay === "custom" ? custom : delay)
  const edit = dueAt !== undefined
  const valid = value !== null || (edit && delay === "keep")

  return <LkSheet title={edit ? "Edit scheduled message" : delivery === "steer" ? "Steer in…" : "Send in…"} onClose={close} busy={busy}>
    <form className="lk-create lk-schedule" onSubmit={(event) => {
      event.preventDefault()
      if (busy || !valid || !text.trim()) return
      setBusy(true)
      setError("")
      void save(text.trim(), value).catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : "The server did not save this schedule.")
        setBusy(false)
      })
    }}>
      <p>{delivery === "steer"
        ? "If the agent is still working, the message steers the running turn. Otherwise, it starts a new turn."
        : "If the agent is still working at the scheduled time, this message joins the native queue. Otherwise, it starts a new turn."}</p>
      <label>Message<textarea maxLength={8000} rows={3} value={text} disabled={busy} onChange={(event) => setText(event.target.value)} /></label>
      <fieldset disabled={busy}>
        <legend>Send after</legend>
        <div className="lk-schedule-times" role="group" aria-label="Delay">
          {edit ? <button className="lk-secondary" type="button" aria-pressed={delay === "keep"}
            onClick={() => setDelay("keep")}>Keep time ({scheduledCountdown(dueAt, Date.now())})</button> : null}
          {minutes.map((time) => <button className="lk-secondary" type="button" aria-pressed={delay === String(time)} key={time}
            onClick={() => setDelay(String(time))}>{time} min</button>)}
          <button className="lk-secondary" type="button" aria-pressed={delay === "custom"} onClick={() => setDelay("custom")}>Custom</button>
        </div>
        {delay === "custom" ? <label htmlFor={field}>Minutes (1–1440)<input id={field} type="number" min={1} max={1440} step={1}
          value={custom} onChange={(event) => setCustom(event.target.value)} /></label> : null}
      </fieldset>
      {error ? <p className="lk-inline-error" role="alert">{error}</p> : null}
      <button className="lk-primary" type="submit" disabled={busy || !text.trim() || !valid}>{busy ? "Saving…" : edit ? "Save schedule" : "Schedule message"}</button>
    </form>
  </LkSheet>
}

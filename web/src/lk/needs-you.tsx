import { useState } from "react"
import { WorkThreadAttention } from "../components/work-thread-attention"
import type { HomeRequest } from "./home-data"

export function LkNeedsYou({ requests, loading, openError }: { requests: HomeRequest[]; loading: boolean; openError?: string }) {
  const [busy, setBusy] = useState("")
  const [error, setError] = useState<{ key: string; message: string }>()
  async function decide(item: HomeRequest, reply: "once" | "reject") {
    if (busy || !item.decide) return
    setBusy(item.key)
    setError(undefined)
    try { await item.decide(reply) }
    catch (reason) { setError({ key: item.key, message: reason instanceof Error ? reason.message : String(reason) }) }
    finally { setBusy("") }
  }
  return <div className="lk-home-scroll lk-requests">
    {openError ? <p className="lk-inline-error" role="alert">{openError}</p> : null}
    {requests.length ? requests.map((item) => <article className="lk-ops-need" key={item.key} aria-busy={busy === item.key || undefined}>
      <small>{item.inlineQuestion?.source === "terminal" ? "PC terminal request" : item.inlineQuestion?.source === "elevation" ? "Server approvals" : item.kind === "question" ? "Question" : "Permission"} · <bdi>{item.sessionTitle}</bdi></small>
      {!item.inlineQuestion || item.disabled ? <strong><bdi>{item.title}</bdi></strong> : null}
      {item.detail ? <p><bdi>{item.detail}</bdi></p> : null}
      <small><bdi>{item.subtitle}</bdi>{item.tag ? <> <span className="lk-lane-tag">{item.tag}</span></> : null}</small>
      {error?.key === item.key ? <p className="lk-inline-error" role="alert">{error.message}</p> : null}
      {item.inlineQuestion && !item.disabled ? <WorkThreadAttention config={item.inlineQuestion.config}
        directory={item.inlineQuestion.directory ?? ""} questions={[item.inlineQuestion.request]} permissions={[]}
        onResolved={item.inlineQuestion.refresh} /> : null}
      <div className="lk-ops-actions">{item.kind === "permission" ? <>
        <button type="button" className="lk-secondary" disabled={Boolean(busy) || item.disabled} onClick={() => void decide(item, "reject")}>Deny</button>
        <button type="button" className="lk-primary" disabled={Boolean(busy) || item.disabled} onClick={() => void decide(item, "once")}>Allow once</button>
      </> : item.inlineQuestion?.source !== "elevation" ? <button type="button" className={item.inlineQuestion ? "lk-secondary" : "lk-primary"} disabled={item.disabled}
        onClick={item.open}>{item.inlineQuestion ? "Open session" : "Answer"}</button> : null}</div>
    </article>) : <div className="lk-empty" role="status"><strong>{loading ? "Checking for requests…" : "No pending requests"}</strong>
      {!loading ? <span>Questions and permissions from your paired machines will appear here.</span> : null}</div>}
  </div>
}

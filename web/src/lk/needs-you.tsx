import { useMemo } from "react"
import { WorkThreadAttention } from "../components/work-thread-attention"
import type { AttentionOutcome } from "../attention-decision"
import type { HomeRequest } from "./home-data"
import { needsYouCopy, needsYouLocale, type NeedsYouCopy, type NeedsYouLocale } from "./needs-you-copy"

function title(item: HomeRequest, t: NeedsYouCopy) {
  switch (item.source) {
    case "terminal": return t("Terminal request")
    case "approvals": return t("Server approvals")
    case "approval": return t("Approval")
    default: return t(item.kind === "question" ? "Question" : "Permission")
  }
}

function Receipt({ outcome, t, locale }: { outcome: AttentionOutcome; t: NeedsYouCopy; locale: NeedsYouLocale }) {
  const { resolution, local, state } = outcome
  const text = state === "closed" ? "Request is no longer pending" : state === "sent" ? "Reply sent to the terminal"
    : resolution?.answeredBy === "cto" ? "Answered by CTO" : local ? "Answered here" : "Answered on another device"
  return <p role="status">{t(text)}{resolution ? <> · <time dateTime={new Date(resolution.answeredAt).toISOString()}>
    {new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(resolution.answeredAt)}
  </time></> : null}</p>
}

export function LkNeedsYou({ requests, loading, openError, locale = needsYouLocale() }: {
  requests: HomeRequest[]; loading: boolean; openError?: string; locale?: NeedsYouLocale
}) {
  const t = useMemo(() => needsYouCopy(locale), [locale])
  const pending = requests.filter((item) => item.inline !== undefined)
  const recent = requests.filter((item) => item.outcome !== undefined)
  return <div className="lk-home-scroll lk-requests" lang={locale} dir={locale === "he" ? "rtl" : "ltr"}>
    {openError ? <p className="lk-inline-error" role="alert" dir="auto">{openError}</p> : null}
    {pending.length ? pending.map((item) => {
      const { inline } = item
      return <article className="lk-ops-need" key={item.key}>
        <header className="lk-request-heading"><strong>{title(item, t)}</strong><span className="lk-untrusted">{t("UNTRUSTED")}</span></header>
        <small><bdi>{item.sessionTitle}</bdi>{item.subtitle ? <> · <bdi>{item.subtitle}</bdi></> : null}
          {item.tag ? <> <span className="lk-lane-tag">{item.tag}</span></> : null}</small>
        <WorkThreadAttention config={inline.config} directory={inline.directory ?? ""}
          questions={inline.kind === "question" ? [inline.request] : []}
          permissions={inline.kind === "permission" ? [inline.request] : []}
          approvalIdentity={{ machineID: inline.machineID, agentID: inline.config.agentId || inline.config.backend,
            sessionID: inline.request.sessionID, directory: inline.directory ?? "" }}
          inline={{ copy: t, approvalsConnection: item.source === "approvals", disabled: item.disabled, onOutcome: inline.record }}
          onResolved={inline.refresh} />
        {item.source !== "approvals" ? <div className="lk-ops-actions">
          <button type="button" className="lk-secondary" disabled={item.disabled} onClick={item.open}>{t("Open session")}</button>
        </div> : null}
      </article>
    }) : <div className="lk-empty" role="status"><strong>{t(loading ? "Checking for requests…" : "No pending requests")}</strong>
      {!loading && !recent.length ? <span>{t("Questions and permissions from your paired machines will appear here.")}</span> : null}</div>}
    {recent.length ? <section className="lk-request-receipts" aria-label={t("Recently resolved")}>
      <h2>{t("Recently resolved")}</h2>
      {recent.map((item) => item.outcome ? <article className="lk-ops-need lk-ops-receipt" key={item.key}>
        <small>{title(item, t)} · <bdi>{item.sessionTitle}</bdi></small>
        <Receipt outcome={item.outcome} t={t} locale={locale} />
      </article> : null)}
    </section> : null}
  </div>
}

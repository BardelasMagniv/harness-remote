import { api } from "../api"
import type { MessageEnvelope } from "../types"
import { readCompanyLive } from "./company-operations"
import type { HomeChat, HomeMachine } from "./home-data"
import { PAPERCLIP_ORIGIN, parseCompanySummary, type BoardInboxItem } from "./unified"

type Turn = {
  source: "PC" | "Company"; name: string; state: string
  done: string[]; doing: string[]; blocked: string[]; chatRef: number; taskRef?: number
}
type Draft = { kind: BoardInboxItem["kind"]; name: string; ref: number }
type Page = { section: string; title: string }
type Evidence = { note: string; available: boolean; turns: Turn[]; drafts?: Draft[] }
const line = (value: string) => value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 150)
const inPeriod = (stamp: number, since: number, until: number) => stamp > since && stamp <= until
const pageRef = (prefix: string, issue: string, title: string): Page | null => /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(issue)
  ? { section: `/${prefix}/issues/${issue}`, title } : null

async function readSummary(signal: AbortSignal) {
  const response = await fetch(`${PAPERCLIP_ORIGIN}/lk/summary`, { credentials: "omit", cache: "no-store", signal })
  return response.ok ? parseCompanySummary(await response.json()) : null
}

function pcDone(messages: readonly MessageEnvelope[], since: number, until: number) {
  const replies = messages.filter(({ info, parts }) => info.role === "assistant" && !info.error && !info.interrupted
    && inPeriod(info.time.completed ?? 0, since, until) && parts.some(part => part.type === "text" && part.text?.trim())).length
  return replies ? [`${replies} completed ${replies === 1 ? "reply" : "replies"} in the available transcript.`] : []
}

/** Freeze projections, not credentials. Open actions stay in the app, indexed by an opaque snapshot-local number. */
export function collectStandupEvidence({
  machines, chats, since, until, openAgent, openPage, signal,
}: {
  machines: readonly HomeMachine[]; chats: readonly HomeChat[]; since: number; until: number
  openAgent: (chatRef: string) => void; openPage: (page: Page) => void; signal: AbortSignal
}) {
  const routes: (() => void)[] = []
  const route = (open: () => void) => routes.push(open) - 1
  const pc = machines.filter(({ name }) => name.trim().toLowerCase() === "pc")
  const online = new Set(pc.filter(({ state }) => state === "online").map(({ key }) => key))
  const eligible = chats.filter(chat => chat.target && online.has(chat.target.machineID) && !chat.disabled
    && (inPeriod(chat.updatedAt, since, until) || chat.working || chat.attention?.length))
    .sort((a, b) => Number(Boolean(b.attention?.length)) - Number(Boolean(a.attention?.length))
      || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
  const selected = eligible.slice(0, 12)
  const pcTurns: Turn[] = selected.map(chat => ({
    source: "PC", name: line(chat.title) || "Untitled chat",
    state: chat.attention?.length ? "Needs you" : chat.working ? "Working" : chat.failed ? "Last update failed" : "Idle",
    blocked: chat.attention?.length ? ["The paired daemon reports a pending question or permission."] : [],
    done: [], doing: chat.working ? ["The paired daemon reports an active turn."] : [],
    chatRef: route(chat.open),
  }))
  async function pcEvidence(): Promise<Evidence> {
    let next = 0, unread = selected.length
    if (unread && !signal.aborted) {
      await new Promise<void>(resolve => {
        const finished = () => { signal.removeEventListener("abort", finished); resolve() }
        signal.addEventListener("abort", finished, { once: true })
        void Promise.all(Array.from({ length: Math.min(3, selected.length) }, async () => {
          while (!signal.aborted && next < selected.length) {
            const index = next++, target = selected[index].target
            if (!target) continue
            const tail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, false, true).catch(() => null)
            if (tail && !signal.aborted) {
              unread--
              pcTurns[index].done = pcDone(tail.messages, since, until)
            }
          }
        })).then(finished, finished)
      })
    }
    return {
      available: online.size > 0, turns: pcTurns,
      note: online.size ? `PC: ${pcTurns.length} available sessions${eligible.length > selected.length ? " (limited)" : ""}${unread ? ` · ${unread} transcripts unavailable` : ""}` : "PC: offline / not connected",
    }
  }
  async function companyEvidence(): Promise<Evidence> {
    const [summary, live] = await Promise.all([
      readSummary(signal).catch(() => null), readCompanyLive(signal).catch(() => null),
    ])
    if (!summary) return { available: false, note: "Company: evidence unavailable", turns: [] }
    const turns: Turn[] = []
    for (const person of [...summary.agents].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 20)) {
      const runs = live?.runs.filter(run => run.agentId === person.id && (!run.startedAt || run.startedAt <= until)) ?? []
      const dated = runs.find(run => run.issueKey && pageRef(summary.company.prefix, run.issueKey, run.title || run.issueKey))
      const page = dated?.issueKey ? pageRef(summary.company.prefix, dated.issueKey, line(dated.title || dated.issueKey)) : null
      const fresh = inPeriod(person.lastActiveAt, since, until)
      const paused = person.status === "paused"
      const currentState = live?.agents.find(agent => agent.id === person.id)?.status ?? person.status
      turns.push({
        source: "Company", name: line(person.name), state: paused ? "Paused" : runs.length ? "Run reported" : !fresh ? "No recent activity" : line(currentState) || "Unknown",
        done: [], blocked: [],
        doing: paused ? [] : runs.slice(0, 3).map(run => `${run.status === "queued" ? "Queued" : "Active"} run${run.issueKey ? `: ${line(run.issueKey)}` : "."}${run.step ? ` · ${line(run.step)}` : ""}`),
        chatRef: route(() => openAgent(person.chatRef)),
        ...(page ? { taskRef: route(() => openPage(page)) } : {}),
      })
    }
    const drafts = (summary.inbox.items ?? []).filter(item => inPeriod(item.updatedAt, since, until)).slice(0, 6).map(item => ({
      kind: item.kind, name: line(item.title), ref: route(() => openPage({ section: item.path, title: item.title })),
    }))
    return {
      available: true, turns, drafts,
      note: `Company: ${turns.length} agents${summary.agents.length > 20 ? " (limited)" : ""}${!live ? " · live runs unavailable" : ""} · completed-run history not included`,
    }
  }
  return { routes, pc: pcEvidence(), company: companyEvidence() }
}

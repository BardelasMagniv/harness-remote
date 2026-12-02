# LK Chats gate

`lkgate.service` serves Standup on tailnet HTTPS `:8443` and Paperclip on `:8445`. The gate accepts Kfir’s exact Tailscale login only from another tailnet device. Requests from ax42 itself are denied even when Tailscale identifies them as Kfir. The gate checks the client address written by Tailscale Serve, not an address supplied by the caller. Leave the UID-0-only loopback protection in `inet lkgate` in place. The Paperclip board cookie is read from `/etc/lkgate/paperclip.env`; keep it out of logs, browser storage, and shell argument lists.

Paperclip browser HTTP writes need both the gate’s exact public `Origin` and `Sec-Fetch-Site: same-origin`. The only exceptions for LK Chats are the narrowly scoped Home routes below. WebSockets require the exact public `Origin`; Chromium does not send `Sec-Fetch-Site` on WebSocket handshakes, and browser scripts cannot forge their handshake origin. A missing or different WebSocket origin is denied.

## Frame bridge v1

Allowed parents are Android `http://localhost` and Electron `lkchats://app`. Electron frame navigations arrive with an empty destination and no referer; Android ones carry the `http://localhost/` referer. Top-level Paperclip keeps its own navigation. In LK Chats, the wrapper owns navigation, back, and theme. The frame emits `lk-ready` once, then `lk-route` as the path/title/history changes. Send JSON objects with `v:1`; frame and parent verify each other’s origin and window. Supported parent messages: `lk-nav` (a same-origin path), `lk-back` (reply `lk-back-result`), and `lk-theme` (`dark` or `light`).

Switching pages from LK Chats establishes a new frame-history root. Switching sections first dismisses open Paperclip dialogs and sheets, using Paperclip’s own dismissal rules. Back uses the same dismissal rules, then traverses only navigation made within the current frame page, not other LK Chats tabs.

**Tasks → +** sends `lk-nav` with `/{prefix}/issues?lk-new-task=1`. The frame removes the control parameter and opens Paperclip’s own **New task** modal using the header button the embed hides; standalone Paperclip still shows that button. The Tasks URL remains clean. No task is created until you submit the form.

In embedded agent chats, **+**, the editor and Send or Stop share one underlined line, with the model picker below. The app sends `lk-text-size` with `size: "s"`, `"m"` or `"l"`; these apply to agent-chat text and the composer only. Standalone Paperclip and task replies are unchanged.

## Upgrade smoke

After a Paperclip upgrade, GET `/lk/selftest` on `:8445` from Kfir’s tailnet. This JSON report checks the current entry bundle for the markup the embed styling depends on. For rendered verification, run these as `kfir` on ax42:

```sh
nice -n 10 /opt/lkgate/node /opt/lkgate/verify-embed.mjs
nice -n 10 /opt/lkgate/node /opt/lkgate/verify-embed.mjs --mobile
```

The verifier opens an isolated localhost-framed Chromium window, checks that the expected selectors are hidden while the direct page keeps its navigation, and exercises **Tasks → +**, Back, theme and live events. It does not submit a task or change company data. Pass an existing directory as an argument to save proof screenshots. A successful `/lk/selftest` marker check does not substitute for the rendered check.

Add `--inbox` to open the first live Inbox item of each available kind. The check confirms that the item opens and that pending approval details offer **Approve** and **Reject** without triggering either action.

Add `--composer` (with or without `--mobile`) to check the agent-chat composer layout and all three text sizes without sending a chat.

The gate also serves read-only JSON at `/lk/summary` on `:8445` (CORS only for the two app origins) and `/lk/agents` on `:8443` (Standup same-origin). The LK Inbox combines Paperclip’s Pending approvals (including requests for revision), open decisions, and open tasks assigned to the signed-in board user. It returns up to 50 newest items, with Paperclip links and a count of the returned items. It is broader than Paperclip’s own Inbox page. Monthly spend comes from Paperclip; unavailable spend is `null`. Open **Inbox** after a gate restart without reauthenticating in the app. If it asks for a password, check the board cookie service and the session response contract rather than entering credentials into the frame.

## LK Chats Home JSON API

These routes exist only on Paperclip `:8445` and only for Android `Origin: http://localhost` and Electron `Origin: lkchats://app`. The same Tailscale peer check applies to reads, writes, and preflight. Clients do not send a board cookie; the gate supplies it to Paperclip on loopback. Other Paperclip API paths are not enabled for these origins.

| Route | Request | Success |
|---|---|---|
| `GET /lk/live` | No body | `{runs, agents, tasks, ceo}` for Marven Tech (`LEA`) |
| `GET /lk/runs` | Optional `before` cursor | `{groups, next, historyLimited}` newest first per agent |
| `GET /lk/runs/:id/transcript` | No body | `{run, messages, available, truncated}` |
| `POST /lk/approvals/:id/approve` | `{}` or `{"note":"…"}` | `{"ok":true}` |
| `POST /lk/approvals/:id/reject` | `{}` or `{"note":"…"}` | `{"ok":true}` |
| `POST /lk/runs/:id/cancel` | `{}` | `{"ok":true}` |

Live runs have `runId`, `agentId`, `agentName`, `issueKey`, `issueTitle`, `goalNumber`, `startedAt`, `status` (`running` or `queued`), and `summary`. Task labels come from the company’s board issues and are plain text; the gate does not relay issue descriptions or execution `nextAction`. The summary is a fixed execution status label, not event, prompt, log, or tool text. Each agent has only `id`, `name`, and `status`, including `idle` and `paused`. `tasks` contains the same three task label fields, for matching delegated OMP sessions. `ceo` contains the current native session ID and alerts published for Home.

History pages carry 60 rows at a time; `historyLimited` means the installed Paperclip API reached its 1,000-run ceiling. Transcript text consists of OMP terminal answer records or the stored Hermes final answer, not raw logs, tool messages, prompts, hidden thoughts or shell output. A run that did not produce a stored answer still appears in history. For large OMP logs the reader examines the latest bounded window and labels incomplete results.

Actions require POST, the exact app origin, `Content-Type: application/json`, `X-LK-Action: 1`, and a UUID. CORS preflight returns `204` and allows `POST` with `content-type,x-lk-action` on these action paths. Empty request bodies are also accepted; notes may contain up to 2,000 characters (8 KiB total request body). Approval actions require a current `pending` approval; `/lk/summary` exposes `status` on approval Inbox items so Home can leave `revision_requested` for the Paperclip Inbox. Cancellation requires a current `running` run. Both checks require the record to be in Marven Tech.

Errors are `{error: "<code>"}`: `404 not_found` (including records outside Marven Tech), `409 approval_not_pending`, `409 run_not_running`, `409 action_in_flight`, `429 rate_limited` with `Retry-After`, and `502 paperclip_unavailable` before dispatch or `502 paperclip_outcome_unknown` after dispatch. On an unknown outcome, refresh the card before deciding whether to retry. Invalid requests also return `400`, `403`, `405`, `413`, or `415`, depending on the failed check. Tailscale rejection occurs before CORS and has no JSON body. The gate allows 30 action attempts per rolling minute across both app origins. It journals each accepted-peer action attempt with route, UUID where valid, and result, never the cookie or note. A dispatched action has paired `dispatching` and result entries with the same attempt ID.

The gate verifies status immediately before dispatch and prevents concurrent Home actions for the same record. Paperclip does not accept an expected-state precondition on these native routes. A concurrent change through a different Paperclip client cannot be made atomic by this gate.

Run `/opt/lkgate/node --test /opt/lkgate/verify-home-rpc.test.mjs` for the fake-upstream contract checks. From another authorized tailnet device, smoke-test the deployed read without changing company data:

```sh
curl --fail-with-body -H 'Origin: lkchats://app' https://ax42.tail833b45.ts.net:8445/lk/live
```

## Weekly company meeting

`GET /lk/weekly?since=<epoch-ms>&until=<epoch-ms>` is same-origin on `:8443`, through the same owner-only tailnet peer check. The time range cannot exceed seven days. The meeting shows quarterly-goal task counts and run outcomes, not business KPIs unless the CEO cites measured evidence in their note. Current doing/blocked state comes from the board; done and finished runs must fall within the selected period. CEO-delegated sessions come from `/var/lib/lkgate/ceo-delegations.json`; the snapshot includes an in-period CEO-authored note when one exists. Missing evidence is labeled. Opening the meeting never wakes a model, posts a decision, or spends money.

The scheduler can read the same snapshot using the installed local command, without granting localhost access to the HTTPS gate:

```sh
sudo systemd-run --quiet --wait --pipe -p User=lkgate -p ProtectHome=yes \
  /opt/lkgate/node /opt/lkgate/weekly-report.mjs <since-epoch-ms> <until-epoch-ms>
```

Deploy the exact reviewed `ops/lkgate` files over their equivalents in `/opt/lkgate`, after backing up those files. Leave the Node runtime, systemd unit, embed assets and nftables table unchanged. Restart only `lkgate.service`; this does not restart the company or personal OMP bridges.

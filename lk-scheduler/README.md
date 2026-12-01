# LK scheduled messages

Run `node lk-scheduler/server.mjs` with Node 22+ under the `kfir` user. It listens only on
`127.0.0.1:5910`. `LK_SCHEDULER_STATE` can override the default `~/.local/state/lk-scheduler`
(private directory, mode 0700). The scheduler needs no package install and does not restart or
change a Harness Remote bridge.

Only hrproxy should route `/lk/schedule` and its subpaths to this listener. Pass the existing
Basic `Authorization` header; overwrite `X-LK-Scheduler-Machine` with the hrproxy listen port
(`5900`, `5901`, or `5902`), not any value supplied by the requester. The scheduler uses that
selector to verify credentials and dispatch over the corresponding loopback bridge
(`4900`, `4901`, or `4902`). It never obtains or accepts an upstream URL from a client.

- `GET /lk/schedule/capabilities` → `{supported:true}`.
- `GET /lk/schedule?agentId=…&sessionId=…` → `{supported,delivery,schedules}`.
- `POST /lk/schedule` accepts `clientRequestId`, `agentId`, `sessionId`, `directory`, `at` (epoch ms),
  `text`, `delivery` (`queue` or `steer` as reported by the bridge), and optional `model` and `variant`.
- `PATCH /lk/schedule/:id` accepts `text` and optional `at`. `DELETE /lk/schedule/:id` cancels.
  `POST /lk/schedule/:id/send` makes it due immediately. Include `agentId` and `sessionId` as
  query parameters for these three operations. Mutations return `{schedule}`.

The scheduler persists a sealed copy of the existing bridge credential only while a message is
waiting or dispatching. AES-256-GCM binds the credential to its machine and chat. Both the queue
file and the locally generated credential key have mode 0600. Let only the scheduler user and
system administrators read them. Terminal actions drop the credential. Do not move the state
without its key or copy the state into logs. Delivery uses the bridge’s normal authenticated
claim/prompt routes and an immutable idempotency key per schedule. A refused action is shown as
not sent; if a prompt request’s result is unknown, the app asks the owner to check the chat rather
than automatically replaying it with a new request ID.

Focused tests: `node --test lk-scheduler/store.test.mjs lk-scheduler/server.test.mjs`.

import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createServer } from "vite"
import { createOmpHistoryLoader } from "../../bridge/src/omp-session-history.js"

const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core")
const route = "/__lk-needs-you"
const entry = `${route}.tsx`
const approvalID = `acp-elev-${"a".repeat(32)}-${"a".repeat(64)}`
const cwd = "/srv/fixture/review"
const command = "printf '%s\\n' readonly-review"
const time = Date.UTC(2026, 11, 6, 14, 32)
const history = []
let conflict = false

const terminalID = "collab-fixture"
const terminalPrompt = "Please download the app to my phone again."
const terminalReply = "You don't need to download it again: the app is already on your phone."
const terminalContext = `Tool: bash\nAction: printf '<review>'\nReason: read only\nRecap: [literal](https://fixture.invalid/approval)\nPath: /tmp/${"no-break-".repeat(8)}`
const escalation = {
  title: `Escalated Approval\n${terminalContext}`,
  choices: ["Allow Once", "Allow Always This Exact Action", "Reject", "Reject With Reason"]
}
const nativeApproval = { title: `Approve tool action?\n${terminalContext}`, choices: ["Approve", "Deny"] }
const root = await mkdtemp(join(tmpdir(), "lk-collab-proof-"))
const messages = await (async () => {
  try {
    const entries = [
      { type: "message", message: { role: "user", content: "Earlier unrelated prompt" } },
      { type: "custom_message", customType: "collab-prompt", attribution: "user", display: true, content: terminalPrompt },
      { type: "message", message: { role: "assistant", stopReason: "toolUse", content: [
        { type: "text", text: "I'll check first." }, { type: "toolCall", id: "status", name: "checkPhone" }] } },
      { type: "message", message: { role: "toolResult", toolCallId: "status", content: "Already installed" } },
      { type: "message", message: { role: "assistant", stopReason: "stop", content: terminalReply } }
    ].map((entry, index) => ({
      ...entry, id: String(index), parentId: index ? String(index - 1) : null, timestamp: new Date(time + index).toISOString()
    }))
    await writeFile(join(root, `terminal_${terminalID}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n"))
    return await createOmpHistoryLoader(root)(terminalID)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})()

const app = `
  import React, { useState } from "react"
  import { createRoot } from "react-dom/client"
  import { LkNeedsYou } from "/src/lk/needs-you.tsx"
  import { WorkThreadAttention } from "/src/components/work-thread-attention.tsx"
  import { TaskDeskMessageContent } from "/src/components/taskdesk-message-content.tsx"
  import { buildConversationTimeline } from "/src/work-thread-timeline.ts"
  import { needsYouCopy } from "/src/lk/needs-you-copy.ts"
  import "/src/styles.css"
  import "/src/taskdesk-theme.css"
  import "/src/work-thread-detail.css"
  import "/src/beautiful-ui-controls.css"
  import "/src/lk/lk-chats.css"
  import "/src/lk/lk-theme.css"
  const params = new URLSearchParams(location.search)
  const locale = params.get("locale") === "he" ? "he" : "en"
  const he = locale === "he"
  const t = needsYouCopy(locale)
  const config = {backend:"omp", agentId:"omp", host:location.hostname, port:Number(location.port), username:"", password:""}
  const option = (label, value, description = "") => ({label, value, description})
  const field = (key, question, options, extra = {}) => ({ key, question, header:"", type:"string", options, multiple:false,...extra })
  const question = (id, form) => ({kind:"question", request:{id, sessionID:id, questions:[], form}})
  const terminal = question("collab-one", {message:"", fields:[field("answer", he ? "איזו אפשרות במסוף?" : "Which terminal option?", [option("Next","Next"),option("Preview","Preview")])]})
  const {title, choices} = params.has("native") ? ${JSON.stringify(nativeApproval)} : ${JSON.stringify(escalation)}
  const terminalApproval = question(${JSON.stringify(terminalID)}, {
    message:"", presentation:"terminal-approval", fields:[field("answer", title, choices.map(label => option(label,label)))]
  })
  const turnPrompt = ${JSON.stringify(terminalPrompt)}
  const turn = {id:"phone-download", agentId:"omp", sessionId:${JSON.stringify(terminalID)}, status:"completed", prompt:turnPrompt}
  const conversation = {id:"terminal-conversation", agentId:"omp", createdAt:new Date(${time}).toISOString(),
    status:"completed", initialPrompt:turnPrompt, turns:[turn], currentTurn:turn}
  const timeline = buildConversationTimeline(conversation, { [turn.sessionId]:${JSON.stringify(messages)} }, {omp:{label:"OMP",backend:"omp"}}, true)
  const ask = question("acp-ask", {
    message: (he ? "בדקו את תכנית השחרור.\\nזהו תרגיל מקומי." : "Review the release plan.\\nThis is a local exercise.") + "\\nhttps://fixture.invalid/ignored",
    html:'<form><a href="https://fixture.invalid/">Unsafe link</a><img src="https://fixture.invalid/pixel"></form>',
    fields:[
      field("path", he ? "איזה מסלול?" : "Which route?", [option(he ? "תצוגה מקדימה" : "Preview", "pre", he ? "בלי פרסום" : "No publication"),option(he ? "שחרור" : "Release","rel")]),
      field("checks", he ? "אילו בדיקות?" : "Which checks?", [option(he ? "נגישות" : "Accessibility","a11y"),option(he ? "תרגום" : "Translation","i18n")], { type:"array", multiple:true }),
      field("note", he ? "הערות" : "Notes", [], {format:"textarea"})
    ]
  })
  const permission = {kind:"permission", request:{id:"acp-permission",sessionID:"acp-permission",digest:"perm-digest",
    permission:he ? "בדיקת שחרור מקומית" : "Inspect the release locally", patterns:[], always:[],
    metadata:{toolName:"bash", command:${JSON.stringify(command)}, cwd:${JSON.stringify(cwd)}, availableReplies:["once","reject"],
      reason:he ? "הרצת בדיקה לקריאה בלבד." : "Use the read-only check."}}}
  const approval = {kind:"question",request:{id:${JSON.stringify(approvalID)},sessionID:"elev-fixture",questions:[{
    question:he ? "גישה זמנית לסביבת בדיקה. לא נדרש לבצע פעולה חיצונית." : "Temporary access to the fixture. No external action will run.",
    header:he ? "הרשאות מוגברות" : "Elevated permissions",custom:false,
    details:params.has("legacy") ? undefined : he ? "יעד: תיקיית בדיקה" : "Target: a disposable fixture directory",
    detailsUrl:"http://100.113.127.95:5905/details/elev-${"a".repeat(32)}/${"a".repeat(64)}",
    options:[option("Approve 15 min","15m",he ? "גישה זמנית" : "Temporary access"),option("Deny","deny",he ? "ללא גישה" : "Do not grant access")]
  }]}}
  const inputs = [
    ["ask", "agent", ask, he ? "תכנון שחרור" : "Release planning"],
    ["permission", "agent", permission, he ? "בדיקות עבודה" : "Workspace check"],
    ["approval", "approvals", approval, he ? "גישה זמנית" : "Temporary access"],
    ["terminal", "terminal", terminal, he ? "מסוף פיתוח" : "Development terminal"],
    ["terminal-approval", "terminal", terminalApproval, he ? "מסוף פיתוח" : "Development terminal"]
  ].filter(([key]) => params.get("only") ? params.get("only") === key : !key.startsWith("terminal"))
  function Fixture() {
    const [receipts, setReceipts] = useState({})
    const requests = inputs.map(([key, source, item, sessionTitle]) => ({
      key, source, kind:item.kind, sessionTitle, subtitle:he ? "שרת · דוגמה" : "Server · Example", open:() => { window.opened = key },
      ...(receipts[key] ? {outcome:receipts[key]} : {inline:{...item, config, directory:"/fixture",
        machineID:"fixture", refresh:() => Promise.resolve(),
        record:outcome => setReceipts(before => ({...before, [key]:outcome}))
      }})
    }))
    return <div className="lk-app"><div className="lk-shell"><main className="lk-home" lang={locale} dir={he ? "rtl" : "ltr"}>
      <header className="lk-section-header lk-home-header"><h1>{t("Needs you")}</h1></header>
      <LkNeedsYou requests={requests} loading={false} locale={locale} />
    </main></div></div>
  }
  function Conversation() {
    const [resolved, resolve] = useState(false)
    return <main className="lk-chat-conversation" style={{ maxWidth: 780, margin: "0 auto", height: "100dvh", padding: 12 }}>
      <div className="uw-conversation-core" style={{ height: "100%", display: "flex", flexDirection: "column" }}>
        <div style={{flex:1, overflow:"auto"}}>{timeline.map(message =>
          <article key={message.info.id} data-role={message.info.role} style={{padding:10}}>
            <TaskDeskMessageContent message={message} lk />
          </article>)}</div>
        {!resolved && <WorkThreadAttention config={config} directory="/fixture" questions={[terminalApproval.request]} permissions={[]}
          onResolved={() => resolve(true)} />}
      </div>
    </main>
  }
  createRoot(document.querySelector("#root")).render(params.has("conversation") ? <Conversation /> : <Fixture />)
`

const vite = await createServer({
  appType: "custom", logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false },
  plugins: [{
    name: "lk-needs-you-fixture",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split("?")[0]
        if (path === route) {
          res.setHeader("content-type", "text/html")
          return res.end(await server.transformIndexHtml(route, `<!doctype html><html data-theme="light">
            <meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>
            <script type="module" src="${entry}"></script></html>`))
        }
        if (!path?.startsWith("/v1/agents/omp/")) return next()
        let raw = ""
        for await (const chunk of req) raw += chunk
        history.push([path, raw ? JSON.parse(raw) : undefined])
        res.setHeader("content-type", "application/json")
        if (conflict && path.endsWith("permission/acp-permission/reply")) {
          res.statusCode = 409
          return res.end(JSON.stringify({ error:"request_changed", resolution:{
            requestId:"acp-permission", digest:"perm-digest", answeredBy:"cto", answeredAt:time }}))
        }
        return res.end("true")
      })
    },
    resolveId(id) { if (id === entry) return entry },
    load(id) { if (id === entry) return app }
  }]
})

let browser
try {
  await vite.listen()
  const url = `http://127.0.0.1:${vite.httpServer.address().port}${route}`
  const out = process.env.SHOT_DIR
  if (out) await mkdir(out, { recursive: true })
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"] })
  const page = await browser.newPage()
  await page.emulateTimezone("UTC")
  const errors = [], outside = []
  page.on("pageerror", (error) => errors.push(String(error)))
  page.on("request", (request) => { if (request.url().includes("fixture.invalid")) outside.push(request.url()) })
  const shot = async (name) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }) }
  for (const locale of ["en", "he"]) for (const width of [390, 1200]) {
    await page.setViewport({ width, height: 844, isMobile: width === 390, hasTouch: width === 390 })
    await page.goto(`${url}?locale=${locale}`)
    await page.waitForSelector(".lk-ops-need:nth-of-type(3)")
    assert.deepEqual(await page.evaluate(() => {
      const inbox = document.querySelector(".lk-requests")
      const cards = inbox.querySelectorAll(".lk-ops-need")
      return {
        direction: inbox.dir, prompts: cards[0].querySelectorAll(".acp-ask-field").length,
        recap: cards[0].querySelector(".lk-untrusted-prose").textContent.includes("https://fixture.invalid/ignored"),
        htmlControls: inbox.querySelectorAll("a, img, svg").length,
        commands: [...cards[1].querySelectorAll("code, pre")].map((node) => node.textContent),
        order: cards[1].querySelector("dl").compareDocumentPosition(cards[1].querySelector(".lk-untrusted-prose")) & 4,
        permissionChoices: cards[1].querySelectorAll(".tdw-attention-actions button").length,
        viewportFits: document.documentElement.scrollWidth === innerWidth && inbox.scrollWidth <= inbox.clientWidth + 1,
      }
    }), { direction: locale === "he" ? "rtl" : "ltr", prompts:3, recap:true, htmlControls:0,
      commands:["bash",command,cwd], order:4, permissionChoices:2, viewportFits:true })
    await shot(`needs-you-${locale}-${width}`)
    await page.click(".lk-ops-need:nth-of-type(3) .tdw-attention-options button:first-child")
    await page.click(".lk-ops-need:nth-of-type(3) .tdw-attention-actions button")
    await page.waitForSelector(".lk-ops-receipt")
    assert.deepEqual(history.at(-1), [`/v1/agents/omp/question/${approvalID}/reply`, { answers: [["Approve 15 min"]] }])
    assert.equal(await page.$eval(".lk-ops-receipt", (card) => card.querySelectorAll("button").length), 0)
    assert.match(await page.$eval(".lk-ops-receipt p", (receipt) => receipt.textContent), locale === "he" ? /נענה כאן/ : /Answered here/)
    await shot(`needs-you-receipt-${locale}-${width}`)
    await page.click("form input[type=radio]")
    for (const checkbox of await page.$$("form input[type=checkbox]")) await checkbox.click()
    await page.type("form textarea", "one note")
    await page.click("form button[type=submit]")
    await page.waitForFunction(() => document.querySelectorAll(".lk-ops-receipt").length === 2)
    assert.deepEqual(history.at(-1), ["/v1/agents/omp/question/acp-ask/reply",
      { answers: [{ values:["pre"] }, { values:["a11y","i18n"] }, { values:["one note"] }] }])
    conflict = true
    await page.click(".bui-approval-card .tdw-attention-actions button:last-child")
    await page.waitForSelector(".lk-ops-receipt time")
    assert.deepEqual(history.at(-1), ["/v1/agents/omp/permission/acp-permission/reply", { reply:"once", digest:"perm-digest" }])
    assert.match(await page.$eval(".lk-ops-receipt time", (receipt) => receipt.parentElement.textContent),
      locale === "he" ? /נענה על ידי ה־CTO · 14:32/ : /Answered by CTO · 14:32/)
    assert.equal(await page.$(".bui-approval-card"), null)
    conflict = false
  }
  for (const key of ["terminal", "approval", "permission", "ask"]) {
    await page.setViewport({ width:390, height:844, isMobile:true, hasTouch:true })
    await page.goto(`${url}?only=${key}`)
    await page.waitForSelector(".lk-ops-need")
    await shot(`needs-you-${key}-en-390`)
  }
  await page.click("form .tdw-attention-actions button[type=button]")
  await page.waitForSelector(".lk-ops-receipt")
  assert.deepEqual(history.at(-1), ["/v1/agents/omp/question/acp-ask/reject", {}])
  await page.goto(`${url}?only=approval&legacy=1`)
  await page.waitForSelector(".tdw-attention-options")
  assert.equal(await page.$eval(".tdw-attention-options button:first-child", (button) => button.disabled), true)
  assert.equal(await page.$eval(".tdw-attention-options button:last-child", (button) => button.disabled), false)
  assert.equal(await page.$(".lk-ops-need a"), null)
  for (const width of [390, 1200]) for (const view of ["conversation", "needs-you"]) for (const [kind, fixture] of [
    ["escalation", escalation], ["native", nativeApproval]
  ]) {
    const locale = view === "needs-you" ? "he" : "en"
    await page.setViewport({ width, height: 844, isMobile: width === 390, hasTouch: width === 390 })
    await page.goto(`${url}?locale=${locale}&${view === "conversation" ? "conversation=1" : "only=terminal-approval"}${kind === "native" ? "&native=1" : ""}`)
    await page.waitForSelector(".acp-ask-approval-context", { visible: true })
    assert.deepEqual(await page.evaluate(() => {
      const form = document.querySelector("form.acp-ask")
      const context = form.querySelector(".acp-ask-approval-context")
      const choices = form.querySelector(".acp-ask-choices")
      const viewport = context.getBoundingClientRect()
      return {
        context: context.textContent,
        untrusted: document.querySelector(".lk-untrusted").textContent,
        choices: Array.from(choices.querySelectorAll("label span"), (span) => span.textContent),
        order: context.compareDocumentPosition(choices) & Node.DOCUMENT_POSITION_FOLLOWING,
        interactiveMarkup: context.querySelectorAll("*").length,
        whiteSpace: getComputedStyle(context).whiteSpace,
        fits: viewport.left >= 0 && viewport.right <= innerWidth && document.documentElement.scrollWidth === innerWidth,
        canSendWithoutChoice: form.checkValidity(),
        skip: Boolean(form.querySelector(".tdw-attention-actions button[type=button]"))
      }
    }), { context: fixture.title, untrusted: locale === "he" ? "תוכן לא מהימן" : "UNTRUSTED", choices: fixture.choices,
      order: 4, interactiveMarkup: 0, whiteSpace: "pre-wrap", fits: true, canSendWithoutChoice: false, skip: false })
    if (view === "conversation") {
      const reply = await page.$eval('[data-role="assistant"]', (row) => row.innerText)
      assert.ok(reply.includes(terminalReply), reply)
      assert.doesNotMatch(reply, /Stopped:/)
      assert.equal(await page.$eval('[data-role="user"]', (row) => row.innerText), terminalPrompt)
    }
    await shot(`collab-${view}-${kind}-${width}`)
    const expected = fixture.choices.at(-1)
    await page.click(".acp-ask-choices label:last-child")
    await page.click("form.acp-ask button[type=submit]")
    await page.waitForSelector("form.acp-ask", { hidden: true })
    assert.deepEqual(history.at(-1), [`/v1/agents/omp/question/${terminalID}/reply`, { answers: [{ values: [expected] }] }])
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(outside, [])
  console.log("Needs you and conversation passed at 390/1200, including exact terminal approval choices and the Collab transcript.")
} finally {
  await browser?.close()
  await vite.close()
}

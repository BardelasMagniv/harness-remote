import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { createServer } from "vite"

const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core")
const route = "/__lk-needs-you"
const entry = `${route}.tsx`
const approvalID = `acp-elev-${"a".repeat(32)}-${"a".repeat(64)}`
const cwd = "/srv/fixture/review"
const command = "printf '%s\\n' readonly-review"
const time = Date.UTC(2026, 11, 6, 14, 32)
const history = []
let conflict = false

const app = `
  import React, { useState } from "react"
  import { createRoot } from "react-dom/client"
  import { LkNeedsYou } from "/src/lk/needs-you.tsx"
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
    ["terminal", "terminal", terminal, he ? "מסוף פיתוח" : "Development terminal"]
  ].filter(([key]) => params.get("only") ? params.get("only") === key : key !== "terminal")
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
  createRoot(document.querySelector("#root")).render(<Fixture />)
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
  assert.deepEqual(errors, [])
  assert.deepEqual(outside, [])
  console.log("Needs you passed: EN/HE × 390/1200, three fields, exact permission, inline approval, Skip, and stale CTO outcome.")
} finally {
  await browser?.close()
  await vite.close()
}

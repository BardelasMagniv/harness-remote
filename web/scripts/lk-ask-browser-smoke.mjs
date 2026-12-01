import assert from "node:assert/strict"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { createServer } from "vite"
import { parseAcpQuestion } from "../../bridge/src/acp-questions.js"

// Run from web with Puppeteer available, or set PUPPETEER_MODULE to its entry point.
const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core")
const fixture = JSON.parse(await readFile(new URL("../../bridge/test/fixtures/omp-ask-19.3.0.json", import.meta.url), "utf8"))
const { params } = fixture.elicitation
const { html } = fixture.toolCall.rawInput
const form = parseAcpQuestion(params, html).form
const fallback = parseAcpQuestion(params).form
const sanitize = {
  ...form,
  html: html.replace("</form>", `
    <img src="http://ask-fixture.invalid/image" alt="blocked">
    <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="safe" onload="window.unexpected=true">
    <script>window.unexpected=true</script>
    <svg><foreignObject><p>Hidden SVG content</p></foreignObject>
      <image href="https://ask-fixture.invalid/image"/><circle fill="url(https://ask-fixture.invalid/paint)"/>
    </svg>
    <table><tr><td>${"Wide table content ".repeat(16)}</td><td>Last column</td></tr></table></form>`)
}

const route = "/__lk-ask-fixture"
const entry = `${route}.tsx`
const app = `
  import React from "react"
  import { createRoot } from "react-dom/client"
  import { AcpQuestionForm } from "/src/components/acp-question-form.tsx"
  import "/src/taskdesk-theme.css"
  import "/src/work-thread-detail.css"
  import "/src/beautiful-ui-controls.css"
  import "/src/taskdesk-mobile-navigation.css"
  const forms = ${JSON.stringify({ form, fallback, sanitize })}
  const form = forms[new URLSearchParams(location.search).get("fixture")] || forms.form
  createRoot(document.querySelector("#root")).render(<main>
    <header><strong>OMP · Test chat</strong></header>
    <article>Compare the values in the form before answering.</article>
    <section className="tdw-attention bui-approval">
      <div className="tdw-attention-heading"><span>Needs your input</span></div>
      <AcpQuestionForm form={form} busy={false} onReply={answers => { window.answer = answers }} />
    </section>
  </main>)
`
const vite = await createServer({
  appType: "custom",
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, hmr: false },
  plugins: [{
    name: "lk-ask-fixture",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url?.split("?")[0] !== route) return next()
        const page = await server.transformIndexHtml(route, `<!doctype html><html lang="en" data-theme="light">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            body { margin: 0; color: var(--td3-text); background: var(--td3-bg); font: 15px system-ui; }
            main { height: 100dvh; width: min(100%, 900px); margin: auto; display: flex; flex-direction: column; }
            header, article { padding: 16px; } article { flex: 1; }
          </style>
          <div id="root"></div><script type="module" src="${entry}"></script></html>`)
        response.setHeader("content-type", "text/html")
        response.end(page)
      })
    },
    resolveId(id) { if (id === entry) return entry },
    load(id) { if (id === entry) return app }
  }]
})

let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  const url = `http://127.0.0.1:${port}${route}`
  const shot = process.env.SHOT_DIR
  if (shot) await mkdir(shot, { recursive: true })
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"] })
  const page = await browser.newPage()
  const pageErrors = []
  page.on("pageerror", (error) => pageErrors.push(String(error)))
  for (const width of [390, 1200]) {
    await page.setViewport({ width, height: 844, isMobile: width === 390, hasTouch: width === 390 })
    await page.goto(url)
    await page.waitForSelector("form svg circle")
    assert.deepEqual(await page.evaluate(() => {
      const card = document.querySelector("form")
      return {
        paragraph: card.querySelector("p").textContent,
        lists: [card.querySelectorAll("ul li").length, card.querySelectorAll("ol li").length],
        table: Array.from(card.querySelectorAll("td"), (td) => td.textContent),
        pre: card.querySelector("pre").textContent,
        image: card.querySelector("img").getAttribute("src").startsWith("data:image/"),
        svg: card.querySelector("circle").getAttribute("fill"),
        checked: Array.from(card.querySelectorAll("input:checked"), (input) => [input.type, input.parentElement.innerText]),
        selects: Array.from(card.querySelectorAll("select"), (select) => [select.multiple, select.selectedOptions[0].textContent]),
        values: Array.from(card.querySelectorAll("input:not([type=radio], [type=checkbox]), textarea"),
          (input) => [input.tagName === "TEXTAREA" ? "textarea" : input.type, input.value]),
        fits: document.documentElement.scrollWidth === innerWidth
      }
    }), {
      paragraph: "Compare a and b before answering.", lists: [2, 2], table: ["a", "42", "b", "7"], pre: "a * b",
      image: true, svg: "teal", checked: [["radio", "Alpha route"], ["checkbox", "X tag"]],
      selects: [[false, "Blue"], [true, "Red"]],
      values: [["text", ""], ["text", ""], ["text", "Initial title"], ["number", "6"], ["date", "2026-12-01"],
        ["email", "example@example.com"], ["url", "https://example.com"], ["textarea", "Initial details"]],
      fits: true
    })
    if (shot) await page.screenshot({ path: join(shot, `ask-${width}-context.png`) })
    if (width === 390) await page.setViewport({ width, height: 500, isMobile: true, hasTouch: true })
    await page.click("input[aria-label='Pick an option — Other']")
    await page.keyboard.type("Alpha route")
    await page.click("[name=answer-1][value='0']")
    await page.select("select[name=answer-2]", "")
    await page.click("select[multiple] + button")
    await page.click("textarea")
    await page.keyboard.press("End")
    await page.keyboard.type(" edited")
    if (shot) await page.screenshot({ path: join(shot, `ask-${width}-controls.png`) })
    await page.click("button[type=submit]")
    assert.deepEqual(await page.evaluate(() => window.answer.slice(0, 4)), [
      { values: [], other: "Alpha route" }, { values: [] }, { values: [] }, { values: [] }
    ])
    await page.click(".tdw-attention-actions button[type=button]")
    assert.equal(await page.evaluate(() => window.answer), null)
  }

  await page.goto(`${url}?fixture=fallback`)
  await page.waitForSelector("form table td")
  assert.deepEqual(await page.$$eval("form table td", (cells) => cells.map((cell) => cell.textContent)), ["a", "42", "b", "7"])
  const outsideRequests = []
  page.on("request", (request) => { if (request.url().includes("ask-fixture.invalid")) outsideRequests.push(request.url()) })
  await page.goto(`${url}?fixture=sanitize`)
  await page.waitForSelector("form img[alt=safe]")
  assert.deepEqual(await page.evaluate(() => {
    const card = document.querySelector("form")
    const region = card.querySelector(".acp-ask-scroll:last-child")
    return {
      unexpected: window.unexpected ?? false,
      forbidden: card.querySelectorAll("script, img[alt=blocked], [onload], foreignObject, svg image, circle[fill^=url]").length,
      wideTableScrolls: region.scrollWidth > region.clientWidth,
      pageFits: document.documentElement.scrollWidth === innerWidth
    }
  }), { unexpected: false, forbidden: 0, wideTableScrolls: true, pageFits: true })
  assert.deepEqual(outsideRequests, [])
  assert.deepEqual(pageErrors, [])
  console.log("OMP ask browser smoke passed at 390px and 1200px")
} finally {
  await browser?.close()
  await vite.close()
}

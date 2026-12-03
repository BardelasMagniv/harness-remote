import assert from "node:assert/strict"
import { createServer } from "vite"

const { default: puppeteer } = await import(process.env.PUPPETEER_MODULE || "puppeteer-core")
const entry = "/__takeover-control.tsx"
const vite = await createServer({
  configFile: false,
  appType: "custom",
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, hmr: false },
  esbuild: { jsx: "automatic" },
  plugins: [{
    name: "takeover-control-fixture",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== "/") return next()
        response.setHeader("Content-Type", "text/html")
        response.end(`<!doctype html><html lang="en" data-theme="light">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <div id="root"></div><script type="module" src="${entry}"></script></html>`)
      })
    },
    resolveId: (id) => id === entry ? id : undefined,
    load: (id) => id === entry ? `
      import { useState } from "react"
      import { createRoot } from "react-dom/client"
      import { TakeoverControl } from "/src/components/takeover-control.tsx"
      import "/src/taskdesk-theme.css"
      import "/src/work-thread-detail.css"
      function Preview() {
        const [status, update] = useState("controlled")
        return <main style={{font:"15px system-ui", maxWidth:720, margin:"auto", color:"var(--td3-text)", background:"var(--td3-panel)"}}>
          <header style={{padding:16, borderBottom:"1px solid #ccc"}}><b>Release checks</b><div>Server · Timed · OMP</div></header>
          {status !== "owner" ? <TakeoverControl reason="Review the release checklist" takingBack={status === "pending"} onTakeBack={() => {
            update("pending")
            setTimeout(() => update("owner"), 600)
          }} /> : <p role="status">You’re controlling this session</p>}
          <section style={{padding:"18px 16px"}}>The release checklist is ready to review.</section>
        </main>
      }
      createRoot(document.querySelector("#root")).render(<Preview />)
    ` : undefined
  }]
})

let browser
try {
  await vite.listen()
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  })
  const page = await browser.newPage()
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/`
  for (const width of [390, 900]) {
    await page.setViewport({ width, height: 480, deviceScaleFactor: 1 })
    await page.goto(url)
    const button = await page.waitForSelector(".tdw-takeover-control button")
    assert.equal(await button.evaluate((el) => el.textContent), "Take back")
    assert.ok((await button.boundingBox()).height >= 44)
    assert.ok(await page.$eval(".tdw-takeover-control", (el) => el.getBoundingClientRect().right <= innerWidth))
    if (width === 390 && process.env.TAKEOVER_SCREENSHOT) {
      await (await page.$("main")).screenshot({ path: process.env.TAKEOVER_SCREENSHOT })
    }
    await button.click()
    await page.waitForSelector(".tdw-takeover-control button:disabled")
    await page.waitForSelector(".tdw-takeover-control", { hidden: true })
    assert.equal(await page.$eval('[role="status"]', (el) => el.textContent), "You’re controlling this session")
  }
  assert.deepEqual(errors, [])
  console.log("Take back control passed in the isolated component fixture at 390px and 900px.")
} finally {
  await browser?.close()
  await vite.close()
}

import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createRequire } from 'node:module'

// The server runbook provides headless Chrome and puppeteer-core. Run from web/.
const require = createRequire(import.meta.url)
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core')
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 4762, strictPort: true } })
let browser
try {
  await server.listen()
  browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--disable-dev-shm-usage', '--disable-background-networking'] })
  const page = await browser.newPage()
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  const url = 'http://127.0.0.1:4762/tests/standup-startup.html'
  const calls = () => page.evaluate(() => window.standupRequests)
  const waitFor = async (condition, description) => {
    try { await page.waitForFunction(condition, { timeout: 3000 }) }
    catch { assert.fail(`${description}; issued ${JSON.stringify(await calls())}; page errors ${JSON.stringify(issues)}`) }
  }

  await page.goto(url)
  await page.waitForSelector('.call-tools button')
  assert.deepEqual(await calls(), [])
  await page.click('#discovery')
  await waitFor(() => window.standupRequests.includes('fast'), 'the first available session loads before global startup finishes')
  await waitFor(() => document.querySelector('.call-summary').textContent.includes('1 done today'), 'the first available history is summarized')
  await page.click('#discovery')
  await waitFor(() => window.standupRequests.includes('slow'), 'the second daemon is read when it becomes online')
  await waitFor(() => document.querySelector('.call-summary').textContent.includes('1 working') && document.querySelector('.call-summary').textContent.includes('1 done today'), 'slow history does not hide available seats')
  const before = (await calls()).filter((key) => key === 'fast').length
  await page.click('.call-tools button')
  try { await page.waitForFunction((count) => window.standupRequests.filter((key) => key === 'fast').length > count, { timeout: 3000 }, before) }
  catch { assert.fail('Refresh must remain actionable while a history is still pending') }
  assert.equal((await calls()).filter((key) => key === 'slow').length, 1, 'Refresh shares a history that is already in flight')

  await page.goto(`${url}?hidden`)
  await page.click('#discovery')
  assert.deepEqual(await calls(), [])
  await page.click('#visible')
  await waitFor(() => window.standupRequests.includes('fast'), 'foregrounding wakes Standup without waiting for the poll interval')
  assert.deepEqual(issues, [])
  console.log('PASS: Standup loads before global startup settles, keeps available seats during a slow read, refreshes, and wakes on visibility')
} finally {
  await browser?.close()
  await server.close()
}

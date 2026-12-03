import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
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

  await page.setViewport({ width: 1264, height: 840 })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.goto(`${url}?layout`)
  await page.waitForSelector('.call-roster .rr:nth-of-type(2)')
  const layout = await page.$eval('.call-roster', (roster) => ({
    overflow: roster.scrollWidth - roster.clientWidth,
    rows: [...roster.querySelectorAll('.rr')].map((row) => {
      const title = row.querySelector('.n')
      const box = title.getBoundingClientRect(), slot = row.getBoundingClientRect(), css = getComputedStyle(title)
      return { left: box.left - slot.left, right: slot.right - box.right, clipped: title.scrollWidth > title.clientWidth,
        ellipsis: css.textOverflow, dir: css.direction, align: css.textAlign, title: title.textContent }
    }),
    context: document.querySelector('.everyone-state').textContent,
  }))
  assert.equal(layout.overflow, 0, 'the roster never scrolls horizontally')
  for (const [index, row] of layout.rows.entries()) {
    assert.ok(row.left >= 6 && row.right >= 6, 'the name fits inside its button rather than centering an over-wide text box')
    assert.ok(row.clipped && row.ellipsis === 'ellipsis' && row.align === 'start', 'overflow truncates at the end of the text')
    assert.equal(row.dir, index === 0 ? 'ltr' : 'rtl')
  }
  assert.match(layout.rows[0].title, /^Deployment · Verify PR/)
  assert.equal(layout.context, 'Server · CTO · Claude Opus 5.5')
  assert.deepEqual(issues, [])
  console.log('PASS: 1264px roster clipping, mixed-direction titles, and machine/tag/model captions')

  const proofDir = process.env.ZOOM_PROOF_DIR
  const picture = (name) => proofDir ? page.screenshot({ path: join(proofDir, name) }) : undefined
  await page.evaluateOnNewDocument(() => {
    const voices = [
      { voiceURI: 'online', lang: 'en-US', localService: false },
      { voiceURI: 'device-en-a', lang: 'en-US', localService: true },
      { voiceURI: 'device-en-b', lang: 'en-GB', localService: true },
      { voiceURI: 'device-en-c', lang: 'en-US', localService: true },
      { voiceURI: 'device-en-d', lang: 'en-US', localService: true },
      { voiceURI: 'device-he', lang: 'he-IL', localService: true },
    ]
    const mock = new EventTarget(), lines = [], invocations = []
    const captionsOnly = new URLSearchParams(location.search).has('no-voices')
    Object.assign(mock, {
      getVoices: () => captionsOnly ? [] : voices,
      speak: (line) => {
        lines.push(line)
        invocations.push({ text: line.text, voice: line.voice.voiceURI, language: line.lang, rate: line.rate, volume: line.volume, cancelled: false })
      },
      cancel: () => { if (invocations.length) invocations.at(-1).cancelled = true },
    })
    Object.defineProperty(window, 'speechSynthesis', { value: mock })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(text) { this.text = text } } })
    Object.assign(window, {
      testSpeech: invocations,
      emitSpeech: (phase, index = lines.length - 1) => lines[index]?.[`on${phase}`]?.(),
    })
    if (new URLSearchParams(location.search).has('android')) {
      const callbacks = new Map(), nativeCalls = []
      const methods = ['listVoices', 'speak', 'stopSpeaking', 'removeListener'].map((name) => ({ name, rtype: 'promise' }))
      methods.push({ name: 'addListener', rtype: 'callback' })
      window.androidBridge = {}
      window.Capacitor = {
        PluginHeaders: [{ name: 'LkVoice', methods }],
        nativeCallback(_plugin, method, options, callback) {
          assertNative(method === 'addListener' && options.eventName === 'speechStarted')
          const token = String(callbacks.size + 1)
          callbacks.set(token, callback)
          return token
        },
        nativePromise(_plugin, method, options) {
          if (method === 'listVoices') return Promise.resolve({ voices: voices.filter((voice) => voice.localService).map((voice) => ({ id: `android-${voice.voiceURI}`, language: voice.lang })) })
          if (method === 'removeListener') { callbacks.delete(options.callbackId); return Promise.resolve() }
          if (method === 'speak') return new Promise((finish) => nativeCalls.push({ options, finish }))
          if (method === 'stopSpeaking') {
            const call = nativeCalls.find((item) => item.options.id === options.id)
            if (call) { call.cancelled = true; call.finish() }
            return Promise.resolve()
          }
          return Promise.reject(new Error(`Unexpected native method ${method}`))
        },
      }
      function assertNative(condition) { if (!condition) throw new Error('Unexpected native listener') }
      window.nativeSpeech = nativeCalls
      window.emitNativeStart = (id) => { for (const callback of callbacks.values()) callback({ id }) }
    }
  })
  const button = async (label, scope = 'body') => {
    for (const candidate of await page.$$(`${scope} button`)) {
      const name = await candidate.evaluate((node) => (node.getAttribute('aria-label') || node.textContent).trim().replace(/^▶\s*/, ''))
      if (name === label) { await candidate.click(); return }
    }
    assert.fail(`No button named ${label}`)
  }
  const openZoom = async (search = 'zoom') => {
    await page.goto(`${url}?${search}`)
    await button('Zoom', '.lk-tabs')
    await page.waitForSelector('.call-main .everyone-card:nth-of-type(4)')
    await waitFor(() => document.querySelector('.call-notice') === null, 'fixture histories finish loading')
    assert.equal(await page.$eval('.lk-home-header h1', (node) => node.textContent), 'Zoom')
  }
  const speech = () => page.evaluate(() => window.testSpeech)
  await page.setViewport({ width: 1264, height: 840 })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }])
  await openZoom()
  await button('Zoom settings', '.call-tools')
  await page.select('.zoom-settings label:nth-child(2) select', '1.25')
  await button('Close', 'dialog[open]')
  await button('Start Zoom', '.call-footer')
  await waitFor(() => window.testSpeech.length === 1, 'starts one offline utterance')
  assert.match((await speech())[0].voice, /^device-en-/)
  assert.equal((await speech())[0].text, 'Waiting for your answer or permission.')
  assert.equal((await speech())[0].rate, 1.25)
  assert.equal(await page.$('.tile.speaking'), null, 'the animated ring waits for the speech event')
  await page.evaluate(() => window.emitSpeech('start'))
  await page.waitForSelector('.tile.blocked.speaking')
  assert.equal(await page.$eval('.tile.speaking', (node) => getComputedStyle(node).animationName), 'zoom-ring')
  await picture('zoom-1264.png')
  await page.setViewport({ width: 1440, height: 900 })
  await picture('zoom-1440.png')
  await page.evaluate(() => window.emitSpeech('end'))
  await waitFor(() => window.testSpeech.length === 2, 'ending the line advances to the second participant')
  const spoken = await speech()
  assert.equal(spoken[1].text, 'Reading project material.')
  assert.notEqual(spoken[0].voice, spoken[1].voice)
  assert.doesNotMatch(JSON.stringify(spoken), /private|synthetic|update\.txt/)
  await page.evaluate(() => window.emitSpeech('start'))
  await page.waitForSelector('.tile.working.speaking')
  await button('Pause', '.call-footer')
  assert.equal((await speech())[1].cancelled, true)
  await button('Resume', '.call-footer')
  await waitFor(() => window.testSpeech.length === 3, 'resume restarts the same caption')
  assert.equal((await speech())[2].text, spoken[1].text)
  await button('Mute', '.call-footer')
  assert.equal((await speech())[2].cancelled, true)
  await page.evaluate(() => { window.emitSpeech('start', 2); window.emitSpeech('end', 2) })
  assert.equal(await page.$('.tile.speaking'), null)
  await button('Next participant', '.call-footer')
  assert.match(await page.$eval('.call-bubble small', (node) => node.textContent), /3 of 4/)
  assert.equal((await speech()).length, 3)
  await button('Unmute', '.call-footer')
  await waitFor(() => window.testSpeech.length === 4, 'unmute voices current caption')
  await button('Next participant', '.call-footer')
  await waitFor(() => window.testSpeech.length === 5, 'skip starts the last line')
  await page.evaluate(() => window.emitSpeech('end'))
  await page.waitForSelector('dialog[open] .call-recap')
  assert.equal(await page.$$eval('.call-recap li', (rows) => rows.length), 4)
  await button('Close', 'dialog[open]')
  await button('Replay', '.call-footer')
  await waitFor(() => window.testSpeech.length === 6, 'saved round replays from the first participant')
  assert.equal((await speech())[5].text, spoken[0].text)
  await button('Tree', '.seg')
  await page.waitForSelector('.call-tree ul li:nth-child(2)')
  await button('Transcript', '.seg')
  assert.match(await page.$eval('.zoom-transcript', (node) => node.textContent), /Reading project material/)
  await button('Call', '.seg')
  await button('End Zoom', '.call-footer')
  await button('Zoom settings', '.call-tools')
  await page.select('.zoom-settings label:nth-child(5) select', 'cats')
  await button('Close', 'dialog[open]')
  await waitFor(() => document.querySelector('.zoom-cat')?.naturalWidth === 64, 'the Cats skin loads the original pixel art')
  await button('Zoom settings', '.call-tools')
  await page.select('.zoom-settings label:nth-child(5) select', 'riso')
  await page.select('.zoom-settings label:nth-child(4) select', 'he')
  await button('סגירה', 'dialog[open]')
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await openZoom()
  await button('התחלת זום', '.call-footer')
  await waitFor(() => window.testSpeech.length === 1, 'new Hebrew round chooses a matching local voice')
  assert.deepEqual((await speech())[0], { text: 'ממתין לתשובה או לאישור שלך.', voice: 'device-he', language: 'he-IL', rate: 1.25, volume: 1, cancelled: false })
  await page.evaluate(() => window.emitSpeech('start'))
  await page.waitForSelector('.tile.speaking .zoom-riso svg')
  assert.equal(await page.$eval('.tile.speaking', (node) => getComputedStyle(node).animationName), 'none')
  assert.equal(await page.$eval('.call-room', (node) => node.dir), 'rtl')
  assert.equal(await page.evaluate(() => innerWidth), 390)
  assert.equal(await page.$eval('.call-roster', (node) => getComputedStyle(node).display), 'none')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.ok(await page.$eval('.call-footer button[aria-label="המשתתף הבא"]', (node) => node.getBoundingClientRect().width >= 44))
  await picture('zoom-390.png')
  if (proofDir) {
    const tabs = await page.$('.lk-tabs')
    await tabs.screenshot({ path: join(proofDir, 'tabs.png') })
  }

  await openZoom('zoom&no-voices')
  await button('התחלת זום', '.call-footer')
  await waitFor(() => document.querySelector('.call-bubble small:last-child')?.textContent.includes('אין קול'), 'no voice yields a visible caption-only message')
  assert.equal((await speech()).length, 0)
  assert.equal(await page.$('.tile.speaking'), null)
  await openZoom('zoom&android')
  await button('התחלת זום', '.call-footer')
  await waitFor(() => window.nativeSpeech.length === 1, 'Android uses its native plugin, not Web Speech')
  const native = await page.evaluate(() => window.nativeSpeech[0].options)
  assert.deepEqual({ ...native, id: '' }, { id: '', chunks: ['ממתין לתשובה או לאישור שלך.'], voice: 'android-device-he', language: 'he-IL', rate: 1.25, volume: 1 })
  assert.equal((await speech()).length, 0)
  assert.equal(await page.$('.tile.speaking'), null)
  await page.evaluate(() => window.emitNativeStart('another-request'))
  assert.equal(await page.$('.tile.speaking'), null)
  await page.evaluate((id) => window.emitNativeStart(id), native.id)
  await page.waitForSelector('.tile.speaking')
  await button('המשתתף הבא', '.call-footer')
  await waitFor(() => window.nativeSpeech.length === 2 && window.nativeSpeech[0].cancelled === true, 'skip targets only the old Android utterance')

  await page.evaluateOnNewDocument(() => {
    if (!new URLSearchParams(location.search).has('export')) return
    const save = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { if (blob.type.startsWith('video/')) window.zoomRecording = blob; return save(blob) }
    window.harnessDesktop = undefined
  })
  await page.evaluate(() => localStorage.removeItem('lk.zoom.v1'))
  await page.setViewport({ width: 1440, height: 900 })
  await openZoom('zoom&export')
  await button('Transcript', '.seg')
  await page.waitForSelector('.zoom-gantt .zoom-bar')
  await picture('zoom-timeline-1440.png')
  await button('Replay activity', '.zoom-history-toolbar')
  await waitFor(() => window.testSpeech.length === 1, 'activity replay speaks ordered events')
  assert.equal((await speech())[0].text, 'Calling in a helper.')
  await button('End Zoom', '.call-footer')
  await button('Zoom settings', '.call-tools')
  await page.select('.zoom-settings label:nth-child(5) select', 'grove')
  await page.click('.zoom-settings label:has(input[type=checkbox]):last-of-type input')
  await picture('zoom-settings-1440.png')
  await button('Close', 'dialog[open]')
  await page.waitForSelector('.zoom-grove .zoom-theme')
  await button('Transcript', '.seg')
  await button('Replay activity', '.zoom-history-toolbar')
  await waitFor(() => window.testSpeech.length === 2, 'activity replay restarted')
  await button('Next participant', '.call-footer')
  await page.waitForSelector('.zoom-shared-screen [data-diff=add]')
  assert.equal(await page.$eval('.zoom-shared-screen [data-diff=add]:last-child', (node) => node.textContent), '+updated example')
  await picture('zoom-shared-1440.png')
  await button('End Zoom', '.call-footer')
  await page.click('.tile.everyone-card')
  {
    const dot = fileURLToPath(new URL('../src/lk/zoom-cats/lead.png', import.meta.url))
    const input = await page.$('dialog input[type=file]'); await input.uploadFile(dot)
    await waitFor(() => Boolean(document.querySelector('dialog .zoom-custom-avatar')), 'valid local image replaces the portrait')
    await button('Remove avatar', 'dialog[open]')
    assert.equal(await page.$('dialog .zoom-custom-avatar'), null)
  }
  await button('Close', 'dialog[open]')
  await button('Zoom settings', '.call-tools')
  await page.select('.zoom-settings select:has(option[value=babble])', 'babble')
  await page.select('.zoom-settings label:nth-child(5) select', 'haunt')
  await page.select('.zoom-settings label:nth-child(2) select', '2')
  await button('Close', 'dialog[open]')
  await page.waitForSelector('.zoom-haunt .zoom-theme')
  await button('Recap', '.call-header')
  await button('Export video', 'dialog[open]')
  await page.waitForFunction(() => window.zoomRecording?.size > 1_000 || document.querySelector('dialog[open]')?.textContent.includes('Video recording failed.'), { timeout: 16_000 })
  assert.ok(await page.evaluate(() => window.zoomRecording?.size > 1_000), 'local Zoom export produced a video')
  if (proofDir) {
    const video = await page.evaluate(async () => {
      const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(window.zoomRecording) })
      return { type: window.zoomRecording.type, data: data.split(',', 2)[1] }
    })
    await writeFile(join(proofDir, `zoom-proof.${video.type === 'video/mp4' ? 'mp4' : 'webm'}`), Buffer.from(video.data, 'base64'))
  }
  assert.deepEqual(issues, [])
  console.log('PASS: Zoom navigation, Web Speech and Android bridge routing, voice/ring/captions, pause/mute/skip, Replay, Tree, Transcript, skins, 390px controls and captions-only fallback')
} finally {
  await browser?.close()
  await server.close()
}

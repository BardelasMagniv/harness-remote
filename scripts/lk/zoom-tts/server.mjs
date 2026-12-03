import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, unlink, mkdtemp, rm } from 'node:fs/promises'
import { BlockList, isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SOCKET = '/run/lkzoom-tts/serve.sock'
const ORIGINS = new Set(['lkchats://app', 'http://localhost'])
const VOICES = {
  kokoro: ['af_heart', 'am_fenrir', 'bf_emma', 'am_michael', 'af_bella', 'bm_george', 'af_sarah', 'am_puck'],
  supertonic: ['F1', 'M1', 'F2', 'M2', 'F3', 'M3', 'F4', 'M4'],
}
const NETWORK = new BlockList()
NETWORK.addSubnet('100.64.0.0', 10, 'ipv4'); NETWORK.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')
const HOST = new BlockList()
HOST.addAddress('100.113.127.95', 'ipv4'); HOST.addAddress('fd7a:115c:a1e0::b2e:7f60', 'ipv6')

export function createZoomTts({ login, captions, synthesize }) {
  let active = false
  const cache = new Map()
  return createServer({ requestTimeout: 8_000, headersTimeout: 5_000, maxHeaderSize: 4096 }, async (req, res) => {
    const origin = req.headers.origin, ip = req.headers['x-forwarded-for']
    const version = typeof ip === 'string' && !ip.includes('%') ? isIP(ip) : 0
    const family = version === 6 ? 'ipv6' : 'ipv4'
    const caller = version && NETWORK.check(ip, family) && !HOST.check(ip, family) && req.headers['tailscale-user-login'] === login
    const answer = (status, headers = {}, bytes) => {
      if (!res.destroyed) res.writeHead(status, { 'cache-control': 'no-store', vary: 'Origin', ...(caller && ORIGINS.has(origin) ? { 'access-control-allow-origin': origin } : {}), ...headers }).end(bytes)
    }
    if (!login || !caller || !ORIGINS.has(origin)) return answer(403)
    if (req.url !== '/v1/tts') return answer(404)
    if (req.method === 'OPTIONS') {
      if (req.headers['access-control-request-method'] !== 'POST') return answer(405)
      if (req.headers['access-control-request-headers']?.toLowerCase() !== 'content-type') return answer(403)
      return answer(204, { 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type' })
    }
    if (req.method !== 'POST') return answer(405, { allow: 'POST' })
    if (req.headers['content-type']?.split(';', 1)[0] !== 'application/json') return answer(415)
    if (Number(req.headers['content-length']) > 384) return answer(413, { connection: 'close' })
    let size = 0
    const chunks = []
    let input
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > 384) return answer(413, { connection: 'close' })
        chunks.push(chunk)
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch { return answer(400) }
    const { engine, slot, text } = input ?? {}
    if ((engine !== 'kokoro' && engine !== 'supertonic') || !Number.isInteger(slot) || slot < 0 || slot >= 8 || !captions.has(text)) return answer(422)
    const key = `${engine}:${slot}:${text}`
    const cached = cache.get(key)
    if (cached) return answer(200, { 'content-type': 'audio/wav' }, cached)
    if (active) return answer(429)
    active = true
    try {
      const wav = await synthesize(engine, VOICES[engine][slot], text)
      if (wav.length > 512_000 || wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') return answer(502)
      if (cache.size >= 48) cache.delete(cache.keys().next().value)
      cache.set(key, wav)
      answer(200, { 'content-type': 'audio/wav' }, wav)
    } catch { answer(502) }
    finally { active = false }
  })
}

function createModel(engine, runtime) {
  let daemon, pending, seq = 0
  return async (voice, text, out) => {
    if (!daemon) {
      const path = fileURLToPath(new URL(`./${engine}-worker.cjs`, import.meta.url))
      const child = spawn(process.execPath, [path], { env: { ...process.env, AGENT_STANDUP_KOKORO_DIR: runtime,
        AGENT_STANDUP_ST_DIR: join(runtime, 'supertonic-3'), OMP_NUM_THREADS: '2' }, stdio: ['pipe', 'pipe', 'ignore'] })
      daemon = child
      const gone = () => { if (daemon === child) { daemon = undefined; pending?.reject(new Error('Synthesis worker unavailable')); pending = undefined } }
      child.on('error', gone); child.on('exit', gone); child.stdin.on('error', gone)
      createInterface({ input: child.stdout }).on('line', (line) => {
        let result
        try { result = JSON.parse(line) } catch { return }
        if (child !== daemon || !pending || pending.id !== result.id) return
        const job = pending; pending = undefined
        if (result.ok) job.resolve()
        else job.reject(new Error('Synthesis failed'))
      })
    }
    const worker = daemon
    const timer = setTimeout(() => worker.kill(), 22_000)
    try {
      await new Promise((resolve, reject) => {
        const id = ++seq
        pending = { id, resolve, reject }
        worker.stdin.write(`${JSON.stringify({ id, voice, text, out, speed: 1, ...(engine === 'supertonic' ? { lang: 'en' } : {}) })}\n`)
      })
    } finally { clearTimeout(timer) }
  }
}

async function start() {
  const login = process.env.LKZOOM_OWNER_LOGIN
  const runtime = process.env.LKZOOM_RUNTIME
  if (!login || !runtime) throw new Error('Zoom TTS is not configured')
  const captions = new Set(JSON.parse(await readFile(new URL('./captions.json', import.meta.url), 'utf8')))
  const model = { kokoro: createModel('kokoro', runtime), supertonic: createModel('supertonic', runtime) }
  const synthesize = async (engine, voice, text) => {
    const dir = await mkdtemp(join(tmpdir(), 'lkzoom-'))
    const wav = join(dir, 'line.wav')
    try { await model[engine](voice, text, wav); return await readFile(wav) }
    finally { await rm(dir, { recursive: true, force: true }) }
  }
  await unlink(SOCKET).catch((error) => { if (error.code !== 'ENOENT') throw error })
  createZoomTts({ login, captions, synthesize }).listen(SOCKET)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await start()

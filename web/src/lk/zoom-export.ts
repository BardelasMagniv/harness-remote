import { Capacitor } from '@capacitor/core'
import { standupAvatar } from './standup-art'
import { saveAndroidZoomVideo } from './voice-device'
import { babbleLine, getNaturalLine } from './zoom-audio'
import { zoomRiso } from './zoom-riso.js'
import { zoomLanguage, type ZoomLine } from './zoom-playback'
import type { ZoomPreferences } from './zoom-preferences'

const FORMATS = ['video/mp4;codecs=avc1.42001E,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/webm']
const MAX_BYTES = 16_000_000
const MAX_SECONDS = 80
const MAX_LINES = 24

export function supportsZoomExport() {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function'
    && typeof AudioContext !== 'undefined' && FORMATS.some((type) => MediaRecorder.isTypeSupported(type))
}

async function portrait(key: string, skin: ZoomPreferences['skin']) {
  const image = new Image()
  const svg = skin === 'riso' ? zoomRiso(key, 'zoom-video-') : standupAvatar(key, 'zoom-video-')
  // Portraits are inline HTML SVG. A data-URL image is standalone XML and needs its namespace.
  const standalone = svg.replace(/^<svg\b(?![^>]*\bxmlns=)/, '<svg xmlns="http://www.w3.org/2000/svg"')
  image.src = `data:image/svg+xml,${encodeURIComponent(standalone)}`
  await image.decode()
  return image
}

function frame(context: CanvasRenderingContext2D, art: HTMLImageElement, text: string, number: number, total: number, signal: boolean, skin: ZoomPreferences['skin']) {
  context.fillStyle = '#12131a'; context.fillRect(0, 0, 960, 540)
  context.fillStyle = '#f5f7fb'; context.font = 'bold 28px system-ui'; context.textAlign = 'start'; context.direction = 'ltr'
  context.fillText(`Zoom  ·  ${number} / ${total}`, 34, 44)
  context.save(); context.beginPath(); context.rect(235, 72, 490, 368); context.clip()
  context.filter = skin === 'grove' ? 'hue-rotate(28deg) saturate(.8)' : skin === 'haunt' ? 'hue-rotate(312deg) brightness(.76)' : 'none'
  context.drawImage(art, 235, 72, 490, 368); context.restore()
  context.strokeStyle = signal ? '#7c9cff' : '#4d5470'; context.lineWidth = signal ? 5 : 2; context.strokeRect(235, 72, 490, 368)
  context.fillStyle = '#eef1fa'; context.fillRect(34, 456, 892, 57)
  context.fillStyle = '#161b28'; context.textAlign = 'center'; context.direction = /[\u0590-\u05ff]/.test(text) ? 'rtl' : 'ltr'
  context.font = '600 25px system-ui'; context.fillText(text, 480, 492, 856)
}

async function recordingLine(context: BaseAudioContext, line: ZoomLine, text: string, settings: ZoomPreferences, signal: AbortSignal) {
  if (settings.muted || !settings.volume) return
  if (settings.engine !== 'babble' && zoomLanguage(text, 'auto') === 'en-US') {
    try { return await getNaturalLine(context, settings.engine === 'supertonic' ? 'supertonic' : 'kokoro', text, line.key,
      AbortSignal.any([signal, AbortSignal.timeout(7_000)])) } catch { signal.throwIfAborted() }
  }
  return babbleLine(context, text, line.key)
}

export async function recordZoomVideo(lines: readonly ZoomLine[], settings: ZoomPreferences, signal: AbortSignal, progress: (label: string) => void) {
  if (!supportsZoomExport() || !lines.length) throw new Error('Video recording is unavailable.')
  const audio = new AudioContext()
  const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 540
  const context = canvas.getContext('2d')
  const mixer = audio.createMediaStreamDestination()
  const stream = canvas.captureStream(24)
  mixer.stream.getAudioTracks().forEach((track) => stream.addTrack(track))
  const clips: { art: HTMLImageElement; text: string; wave?: AudioBuffer; duration: number }[] = []
  const portraits = new Map<string, Promise<HTMLImageElement>>()
  let time = 0
  try {
    await audio.resume()
    for (const line of lines.slice(0, MAX_LINES)) {
      signal.throwIfAborted()
      const text = settings.language === 'auto' ? line.text : line.localized?.[settings.language] ?? line.text
      let picture = portraits.get(line.key)
      if (!picture) { picture = portrait(line.key, settings.skin); portraits.set(line.key, picture) }
      const [art, wave] = await Promise.all([picture, recordingLine(audio, line, text, settings, signal)])
      const duration = Math.max(0.8, (wave?.duration ?? 1.8) / settings.rate + 0.25)
      if (time + duration > MAX_SECONDS && clips.length) break
      clips.push({ art, text, wave, duration }); time += duration
    }
    if (!context) throw new Error('Canvas is unavailable.')
    signal.throwIfAborted()
    const mimeType = FORMATS.find((type) => MediaRecorder.isTypeSupported(type))!
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_050_000, audioBitsPerSecond: 64_000 })
    const chunks: Blob[] = []
    const finished = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = () => reject(new Error('Video recording failed.'))
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType.split(';', 1)[0] }))
    })
    void finished.catch(() => undefined)
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop() }
    const gain = audio.createGain(); gain.gain.value = settings.volume; gain.connect(mixer)
    let raf = 0
    let index = 0, boundary = 0
    const start = audio.currentTime + 0.15
    for (const clip of clips) {
      if (clip.wave) {
        const source = audio.createBufferSource(); source.buffer = clip.wave; source.playbackRate.value = settings.rate
        source.connect(gain); source.start(start + boundary)
      }
      boundary += clip.duration
    }
    frame(context, clips[0].art, clips[0].text, 1, clips.length, false, settings.skin)
    recorder.start(500)
    signal.addEventListener('abort', stop, { once: true })
    let ended = clips[0].duration
    const tick = () => {
      const elapsed = audio.currentTime - start
      if (elapsed >= time || signal.aborted) { stop(); return }
      while (index + 1 < clips.length && elapsed >= ended) ended += clips[++index].duration
      const clip = clips[index]
      frame(context, clip.art, clip.text, index + 1, clips.length, Boolean(clip.wave) && (settings.motion ? Math.floor(elapsed * 6) % 2 === 0 : true), settings.skin)
      raf = requestAnimationFrame(tick)
    }
    progress('Recording video…'); raf = requestAnimationFrame(tick)
    let watchdog = 0
    try {
      watchdog = window.setTimeout(stop, (time + 5) * 1000)
      const video = await finished
      signal.throwIfAborted()
      if (video.size <= 0 || video.size > MAX_BYTES) throw new Error('Video recording failed.')
      return video
    } finally { window.clearTimeout(watchdog); cancelAnimationFrame(raf); signal.removeEventListener('abort', stop) }
  } finally {
    stream.getTracks().forEach((track) => track.stop())
    await audio.close()
  }
}

export async function saveZoomVideo(video: Blob) {
  const format = video.type === 'video/mp4' ? 'mp4' : 'webm'
  if (window.harnessDesktop?.saveZoomVideo) return window.harnessDesktop.saveZoomVideo(format, await video.arrayBuffer())
  if (Capacitor.getPlatform() === 'android') {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader(); reader.onerror = () => reject(new Error('Video could not be read.'))
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]); reader.readAsDataURL(video)
    })
    return saveAndroidZoomVideo(format, base64)
  }
  const uri = URL.createObjectURL(video), anchor = document.createElement('a')
  anchor.href = uri; anchor.download = `lk-zoom.${format}`; anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(uri), 30_000)
  return true
}

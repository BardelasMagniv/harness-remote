import type { ZoomAudio } from './zoom-playback'

export type ZoomSkin = 'illustrated' | 'riso' | 'cats'
export type ZoomPreferences = ZoomAudio & {
  locale: 'device' | 'en' | 'he'; skin: ZoomSkin; captions: boolean; you: boolean; sounds: boolean; motion: boolean
}
const KEY = 'lk.zoom.v1'
export const defaultZoomPreferences: ZoomPreferences = {
  muted: false, rate: 1, volume: 1, language: 'auto', locale: 'device', skin: 'illustrated', captions: true, you: false, sounds: false, motion: true,
}
export const ZOOM_RATES = [0.75, 1, 1.25, 1.5, 2]

export function loadZoomPreferences(): ZoomPreferences {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return { ...defaultZoomPreferences }
    return {
      muted: raw.muted === true,
      rate: ZOOM_RATES.includes(raw.rate) ? raw.rate : 1,
      volume: typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? Math.max(0, Math.min(1, raw.volume)) : 1,
      language: raw.language === 'he' || raw.language === 'en' ? raw.language : 'auto',
      locale: raw.locale === 'he' || raw.locale === 'en' ? raw.locale : 'device',
      skin: raw.skin === 'riso' || raw.skin === 'cats' ? raw.skin : 'illustrated',
      captions: raw.captions !== false, you: raw.you === true, sounds: raw.sounds === true, motion: raw.motion !== false,
    }
  } catch { return { ...defaultZoomPreferences } }
}
export function saveZoomPreferences(value: ZoomPreferences) {
  try { localStorage.setItem(KEY, JSON.stringify(value)) } catch { /* Private browsing may not allow persistence. */ }
}
export function lastZoom() {
  try {
    const at = Number(localStorage.getItem('lk.zoom.finished-at'))
    return Number.isSafeInteger(at) && at > Date.now() - 7 * 86_400_000 && at <= Date.now() ? at : undefined
  } catch { return undefined }
}
export function rememberZoom(at: number) {
  try { localStorage.setItem('lk.zoom.finished-at', String(at)) } catch { /* The current round still works. */ }
}

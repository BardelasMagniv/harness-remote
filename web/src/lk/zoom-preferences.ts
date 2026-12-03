import type { ZoomAudio } from './zoom-playback'

export type ZoomSkin = 'illustrated' | 'riso' | 'cats' | 'grove' | 'haunt'
export type ZoomPreferences = ZoomAudio & {
  locale: 'device' | 'en' | 'he'; skin: ZoomSkin; captions: boolean; you: boolean; sounds: boolean; motion: boolean
  screen: boolean; station: string; radioVolume: number; avatars: Record<string, string>
}
const KEY = 'lk.zoom.v1'
export const defaultZoomPreferences: ZoomPreferences = {
  muted: false, rate: 1, volume: 1, language: 'auto', locale: 'device', skin: 'illustrated', captions: true, you: false, sounds: false, motion: true,
  engine: 'device', screen: false, station: '', radioVolume: 0.35, avatars: {},
}
export const ZOOM_RATES = [0.75, 1, 1.25, 1.5, 2]
export const ZOOM_STATIONS = [
  ['fip', 'FIP'], ['fipgroove', 'FIP Groove'], ['fipjazz', 'FIP Jazz'], ['fipelectro', 'FIP Electro'],
  ['fipreggae', 'FIP Reggae'], ['fiprock', 'FIP Rock'], ['fipnouveautes', 'FIP Nouveautés'], ['fippop', 'FIP Pop'],
] as const

function readAvatars(raw: unknown): Record<string, string> {
  return raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).slice(-40).filter((entry): entry is [string, string] => {
    const [key, value] = entry
    return key.length <= 800 && typeof value === 'string' && value.length <= 70_000 && /^data:image\/webp;base64,[a-z0-9+/]+=*$/i.test(value)
  })) : {}
}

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
      skin: ['riso', 'cats', 'grove', 'haunt'].includes(raw.skin) ? raw.skin : 'illustrated',
      captions: raw.captions !== false, you: raw.you === true, sounds: raw.sounds === true, motion: raw.motion !== false,
      engine: ['kokoro', 'supertonic', 'babble'].includes(raw.engine) ? raw.engine : 'device',
      screen: raw.screen === true,
      station: ZOOM_STATIONS.some(([id]) => id === raw.station) ? raw.station : '',
      radioVolume: typeof raw.radioVolume === 'number' && Number.isFinite(raw.radioVolume) ? Math.max(0, Math.min(1, raw.radioVolume)) : 0.35,
      avatars: readAvatars(raw.avatars),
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

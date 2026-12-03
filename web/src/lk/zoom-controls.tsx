import { zoomCopy, type ZoomLocale } from './zoom-copy'
import { ZOOM_RATES, ZOOM_STATIONS, type ZoomPreferences } from './zoom-preferences'

export function ZoomSettings({ preferences: prefs, change, locale }: {
  preferences: ZoomPreferences; change(patch: Partial<ZoomPreferences>): void; locale: ZoomLocale
}) {
  const t = zoomCopy(locale)
  const toggle = (key: 'captions' | 'you' | 'sounds' | 'motion' | 'screen', label: string) =>
    <label key={key}><span>{t(label)}</span><input type="checkbox" checked={prefs[key]} onChange={(event) => change({ [key]: event.target.checked })} /></label>
  return <div className="zoom-settings" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <label><span>{t('Volume')}</span><input type="range" min="0" max="100" value={Math.round(prefs.volume * 100)} onChange={(event) => change({ volume: event.target.valueAsNumber / 100 })} /><output>{Math.round(prefs.volume * 100)}%</output></label>
    <label><span>{t('Speed')}</span><select value={prefs.rate} onChange={(event) => change({ rate: Number(event.target.value) })}>{ZOOM_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select></label>
    <label><span>{t('Voice language')}</span><select value={prefs.language} onChange={(event) => change({ language: event.target.value as ZoomPreferences['language'] })}><option value="auto">{t('By caption')}</option><option value="en">{t('English')}</option><option value="he">{t('Hebrew')}</option></select></label>
    <label><span>{t('Room language')}</span><select value={prefs.locale} onChange={(event) => change({ locale: event.target.value as ZoomPreferences['locale'] })}><option value="device">{t('Device default')}</option><option value="en">{t('English')}</option><option value="he">{t('Hebrew')}</option></select></label>
    <label><span>{t('Cast')}</span><select value={prefs.skin} onChange={(event) => change({ skin: event.target.value as ZoomPreferences['skin'] })}><option value="illustrated">{t('Illustrated')}</option><option value="riso">{t('Two-ink print')}</option><option value="cats">{t('Cats')}</option><option value="grove">{t('Woodland')}</option><option value="haunt">{t('Spooky Night')}</option></select></label>
    <label><span>{t('Voice engine')}</span><select value={prefs.engine} onChange={(event) => change({ engine: event.target.value as ZoomPreferences['engine'] })}><option value="device">{t('Device voices')}</option><option value="kokoro">Kokoro</option><option value="supertonic">Supertonic</option><option value="babble">{t('Cartoon babble')}</option></select></label>
    <p className="call-context">{t('Natural voices use the private Zoom service for English. Hebrew and unavailable natural voices use device speech.')}</p>
    <label><span>{t('Radio')}</span><select value={prefs.station} onChange={(event) => change({ station: event.target.value })}><option value="">{t('Off')}</option>{ZOOM_STATIONS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    <label><span>{t('Radio volume')}</span><input type="range" min="0" max="100" value={Math.round(prefs.radioVolume * 100)} onChange={(event) => change({ radioVolume: event.target.valueAsNumber / 100 })} /></label>
    {toggle('captions', 'Captions')}{toggle('you', 'Include your update')}{toggle('sounds', 'Room sounds')}{toggle('motion', 'Ambient motion')}
    {toggle('screen', 'Show shared tool output')}
    <p className="call-context">{t('Shared output can contain private paths, commands, or secrets. It stays out of speech and exported video.')}</p>
  </div>
}

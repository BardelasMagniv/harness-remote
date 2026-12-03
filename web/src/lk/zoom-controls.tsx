import { zoomCopy, type ZoomLocale } from './zoom-copy'
import { ZOOM_RATES, type ZoomPreferences } from './zoom-preferences'

export function ZoomSettings({ preferences: prefs, change, locale }: {
  preferences: ZoomPreferences; change(patch: Partial<ZoomPreferences>): void; locale: ZoomLocale
}) {
  const t = zoomCopy(locale)
  const toggle = (key: 'captions' | 'you' | 'sounds' | 'motion', label: string) =>
    <label key={key}><span>{t(label)}</span><input type="checkbox" checked={prefs[key]} onChange={(event) => change({ [key]: event.target.checked })} /></label>
  return <div className="zoom-settings" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <label><span>{t('Volume')}</span><input type="range" min="0" max="100" value={Math.round(prefs.volume * 100)} onChange={(event) => change({ volume: event.target.valueAsNumber / 100 })} /><output>{Math.round(prefs.volume * 100)}%</output></label>
    <label><span>{t('Speed')}</span><select value={prefs.rate} onChange={(event) => change({ rate: Number(event.target.value) })}>{ZOOM_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select></label>
    <label><span>{t('Voice language')}</span><select value={prefs.language} onChange={(event) => change({ language: event.target.value as ZoomPreferences['language'] })}><option value="auto">{t('By caption')}</option><option value="en">{t('English')}</option><option value="he">{t('Hebrew')}</option></select></label>
    <label><span>{t('Room language')}</span><select value={prefs.locale} onChange={(event) => change({ locale: event.target.value as ZoomPreferences['locale'] })}><option value="device">{t('Device default')}</option><option value="en">{t('English')}</option><option value="he">{t('Hebrew')}</option></select></label>
    <label><span>{t('Cast')}</span><select value={prefs.skin} onChange={(event) => change({ skin: event.target.value as ZoomPreferences['skin'] })}><option value="illustrated">{t('Illustrated')}</option><option value="riso">{t('Two-ink print')}</option><option value="cats">{t('Cats')}</option></select></label>
    {toggle('captions', 'Captions')}{toggle('you', 'Include your update')}{toggle('sounds', 'Room sounds')}{toggle('motion', 'Ambient motion')}
  </div>
}

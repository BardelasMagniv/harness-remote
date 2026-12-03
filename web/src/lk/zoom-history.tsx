import type { StandupSeat } from './standup-call'
import type { ZoomLine } from './zoom-playback'
import { zoomCopy, zoomStatusCopy, type ZoomLocale } from './zoom-copy'

export function zoomEventLines(seats: readonly StandupSeat[], locale: ZoomLocale): ZoomLine[] {
  return seats.flatMap((seat) => seat.events.map(({ label, ...event }) => {
    const localized = { en: `${label}.`, he: `${zoomStatusCopy(label, 'he')}.` }
    return { ...event, key: seat.key, title: seat.title, text: localized[locale], localized }
  })).sort((left, right) => (left.at ?? 0) - (right.at ?? 0)).slice(-120)
}

export function ZoomHistory({ seats, locale, replay, open }: { seats: readonly StandupSeat[]; locale: ZoomLocale;
  replay(lines: ZoomLine[]): void; open(key: string): void }) {
  const t = zoomCopy(locale), lines = zoomEventLines(seats, locale)
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const timed = seats.filter((seat) => seat.spans.length)
  const spans = timed.flatMap((seat) => seat.spans)
  const first = spans.length ? Math.min(...spans.map(({ start }) => start)) : 0
  const last = spans.length ? Math.max(...spans.map(({ end }) => end)) : 0
  const range = Math.max(1, last - first)
  return <>
    <div className="zoom-history-toolbar"><button className="btn" type="button" disabled={!lines.length} onClick={() => replay(lines)}>{t('Replay activity')}</button></div>
    <section className="zoom-gantt" aria-label={t('Activity timeline')}>
      <h3>{t('Activity timeline')}</h3>
      {spans.length ? <><div className="zoom-gantt-axis" dir="ltr"><time>{date.format(first)}</time><time>{date.format(last)}</time></div>
        {timed.map((seat) => <div className="zoom-gantt-row" key={seat.key}>
          <button className="btn" type="button" onClick={() => open(seat.key)}><bdi>{seat.title}</bdi></button>
          <div className="zoom-gantt-bars" dir="ltr">{seat.spans.map((span, index) => <button className="zoom-bar" type="button" key={index}
            style={{ left: `${(span.start - first) / range * 100}%`, width: `${Math.max(0.7, (span.end - span.start) / range * 100)}%` }}
            title={`${zoomStatusCopy(span.label, locale)} · ${((span.end - span.start) / 1000).toFixed(1)} s`}
            aria-label={`${zoomStatusCopy(span.label, locale)}, ${date.format(span.start)}`}
            onClick={() => { const at = lines.findIndex((line) => line.key === seat.key && (line.at ?? 0) >= span.start); replay(at < 0 ? lines : lines.slice(at)) }} />)}</div>
        </div>)}</> : <p>{t('No recorded tool durations.')}</p>}
    </section>
    <ol className="zoom-transcript">{[...lines].reverse().map((line, index) => <li key={index}>
      <time>{line.at ? date.format(line.at) : '—'}</time><button type="button" className="btn" onClick={() => open(line.key)}><bdi>{line.title}</bdi></button><span>{line.text}</span>
    </li>)}</ol>
  </>
}

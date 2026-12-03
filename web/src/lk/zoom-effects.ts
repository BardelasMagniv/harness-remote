export type ZoomReaction = '👏' | '☕' | '🎉'

export function createZoomEffects() {
  let context: AudioContext | undefined
  function enable() {
    if (typeof AudioContext === 'undefined') return
    try {
      context ??= new AudioContext()
      void context.resume().catch(() => undefined)
    } catch { /* Captions and visual reactions continue without Web Audio. */ }
  }
  function play(kind: ZoomReaction | 'typing', volume: number) {
    if (context?.state !== 'running' || volume === 0) return
    const pitches = kind === '👏' ? [145, 170, 133] : kind === '☕' ? [170, 205, 240] : kind === '🎉' ? [392, 494, 587] : [148, 169]
    const now = context.currentTime
    for (const [index, pitch] of pitches.entries()) {
      const at = now + index * (kind === '☕' ? 0.14 : 0.07)
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.type = kind === 'typing' || kind === '👏' ? 'triangle' : 'sine'
      oscillator.frequency.setValueAtTime(pitch, at)
      oscillator.frequency.exponentialRampToValueAtTime(pitch * 0.71, at + 0.11)
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime((kind === 'typing' ? 0.022 : 0.09) * volume + 0.0001, at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.115)
      oscillator.connect(gain).connect(context.destination)
      oscillator.start(at)
      oscillator.stop(at + 0.12)
    }
  }
  function stop() { if (context?.state === 'running') void context.suspend().catch(() => undefined) }
  function close() { void context?.close().catch(() => undefined); context = undefined }
  return { enable, play, stop, close }
}

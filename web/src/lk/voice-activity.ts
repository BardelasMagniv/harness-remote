export function createVoiceActivity(): (rms: number, now: number) => "started" | "ended" | null {
  let noise = 0.004
  let onset = -1
  let lastVoice = -1
  let active = false
  return (rms, now) => {
    const audible = rms >= Math.max(active ? 0.014 : 0.018, noise * (active ? 2 : 3.5))
    if (audible) {
      lastVoice = now
      if (onset < 0) onset = now
      if (!active && now - onset >= 130) { active = true; return "started" }
    } else if (!active) {
      onset = -1
      noise = noise * 0.95 + rms * 0.05
    } else if (now - lastVoice >= 1200) {
      active = false
      onset = -1
      return "ended"
    }
    return null
  }
}

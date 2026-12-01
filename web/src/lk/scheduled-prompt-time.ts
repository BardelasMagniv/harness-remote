export function delayMinutes(value: string): number | null {
  if (!/^\d{1,4}$/.test(value)) return null
  const minutes = Number(value)
  return minutes >= 1 && minutes <= 1440 ? minutes : null
}

export function scheduledCountdown(at: number, now: number): string {
  const remaining = Math.ceil((at - now) / 1000)
  if (remaining <= 0) return "Due now"
  const seconds = String(remaining % 60).padStart(2, "0")
  return `${Math.floor(remaining / 60)}:${seconds}`
}

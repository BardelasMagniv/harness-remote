export function appendDictation(draft: string, spoken: string): string {
  const text = spoken.trim()
  return text ? `${draft}${draft && !/\s$/.test(draft) ? " " : ""}${text}` : draft
}

export function replySpeechLanguage(text: string): "he-IL" | "en-US" {
  let hebrew = 0
  let other = 0
  for (const char of text) {
    if (!/\p{Letter}/u.test(char)) continue
    if (/\p{Script=Hebrew}/u.test(char)) hebrew++
    else other++
  }
  return hebrew > other ? "he-IL" : "en-US"
}

export function splitSpeechText(text: string, limit = 1500): string[] {
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError("Speech chunk size must fit a Unicode code point.")
  const result: string[] = []
  let remaining = text.trim()
  while (remaining.length > limit) {
    const breakAt = remaining.lastIndexOf(" ", limit)
    const end = breakAt > 0 ? breakAt : limit - (/[\uD800-\uDBFF]/.test(remaining[limit - 1]) ? 1 : 0)
    result.push(remaining.slice(0, end))
    remaining = remaining.slice(end).trimStart()
  }
  if (remaining) result.push(remaining)
  return result
}

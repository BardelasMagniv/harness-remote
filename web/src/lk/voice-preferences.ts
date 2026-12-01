import { useEffect, useState } from "react"
import type { VoiceLanguage } from "./voice-device"

const DICTATION_LANGUAGE = "lk-chats.dictation-language.v1"
const CHANGE = "lk-chats:dictation-language"
const AUTO_READ = "lk-chats.auto-read.v1:"

export function loadDictationLanguage(): VoiceLanguage {
  try {
    const saved = localStorage.getItem(DICTATION_LANGUAGE)
    if (saved === "he-IL" || saved === "en-US") return saved
  } catch { /* Storage is optional. */ }
  return navigator.language.toLowerCase().startsWith("he") ? "he-IL" : "en-US"
}

export function saveDictationLanguage(language: VoiceLanguage) {
  try { localStorage.setItem(DICTATION_LANGUAGE, language) } catch { /* Storage is optional. */ }
  window.dispatchEvent(new CustomEvent(CHANGE, { detail: language }))
}

export function useDictationLanguage(): VoiceLanguage {
  const [language, setLanguage] = useState(loadDictationLanguage)
  useEffect(() => {
    const changed = (event: Event) => {
      if (event instanceof CustomEvent && (event.detail === "he-IL" || event.detail === "en-US")) setLanguage(event.detail)
    }
    window.addEventListener(CHANGE, changed)
    return () => window.removeEventListener(CHANGE, changed)
  }, [])
  return language
}

export function autoReadReplies(key: string): boolean {
  try { return localStorage.getItem(`${AUTO_READ}${key}`) === "1" } catch { return false }
}

export function saveAutoReadReplies(key: string, enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(`${AUTO_READ}${key}`, "1")
    else localStorage.removeItem(`${AUTO_READ}${key}`)
  } catch { /* The current view still follows the switch. */ }
}

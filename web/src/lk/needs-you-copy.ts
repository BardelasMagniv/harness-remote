const hebrew = {
  "Needs you": "נדרשת תגובתך",
  "UNTRUSTED": "תוכן לא מהימן",
  "Terminal request": "בקשת מסוף",
  "Server approvals": "אישורי שרת",
  "Approval": "אישור",
  "Question": "שאלה",
  "Permission": "הרשאה",
  "Open session": "פתיחת שיחה",
  "Checking for requests…": "מחפש בקשות…",
  "No pending requests": "אין בקשות ממתינות",
  "Questions and permissions from your paired machines will appear here.": "שאלות ובקשות הרשאה מהמחשבים המחוברים יוצגו כאן.",
  "Recently resolved": "טופלו לאחרונה",
  "Answered here": "נענה כאן",
  "Reply sent to the terminal": "התשובה נשלחה למסוף",
  "Answered on another device": "נענה במכשיר אחר",
  "Answered by CTO": "נענה על ידי ה־CTO",
  "Request is no longer pending": "הבקשה כבר לא ממתינה",
  "This request changed or closed before your reply.": "הבקשה השתנתה או נסגרה לפני שהתשובה נשלחה.",
  "Answer each question before continuing.": "יש לענות על כל השאלות כדי להמשיך.",
  "Unable to confirm the reply. Check the connection and try again.": "לא ניתן לאמת את התשובה. יש לבדוק את החיבור ולנסות שוב.",
  "Agent questions": "שאלות מהסוכן",
  "Send answer": "שליחת תשובה",
  "Sending…": "שולח…",
  "Skip": "דילוג",
  "Deny": "דחייה",
  "Allow once": "אישור חד־פעמי",
  "Always allow": "אישור קבוע",
  "Other": "תשובה אחרת",
  "Clear selection": "ניקוי הבחירה",
  "Type your own answer": "הקלדת תשובה משלך",
  "Type another answer...": "הקלדת תשובה אחרת…",
  "Answer any fields you want. You can clear a preselected answer.": "אפשר לענות רק על השדות הרצויים ולנקות בחירה קודמת.",
  "Tool": "כלי",
  "Command": "פקודה",
  "Working directory": "תיקיית עבודה",
  "Target file": "קובץ יעד",
  "Not supplied by the harness": "לא סופק על ידי הסוכן",
  "Requested scope": "היקף מבוקש",
  "Exact request details": "פרטי הבקשה המדויקים",
  "Exact details are unavailable. You can deny, but cannot approve from this card.": "הפרטים המדויקים אינם זמינים. אפשר לדחות, אך לא לאשר מכרטיס זה.",
  "CTO declined": "ה־CTO דחה",
} as const

export type NeedsYouCopy = (text: keyof typeof hebrew) => string
export type NeedsYouLocale = "en" | "he"

export function needsYouLocale(): NeedsYouLocale {
  const language = typeof navigator === "undefined" ? "en" : navigator.language
  return /^(he|iw)(-|$)/i.test(language) ? "he" : "en"
}

export function needsYouCopy(locale: NeedsYouLocale): NeedsYouCopy {
  return (text) => locale === "he" ? hebrew[text] : text
}

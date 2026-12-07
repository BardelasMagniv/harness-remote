import { createElement, useId, useMemo, useRef, useState, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import type { AcpQuestionAnswer, AcpQuestionField, QuestionRequest } from "../types"
import { needsYouCopy, needsYouLocale, type NeedsYouCopy } from "../lk/needs-you-copy"
import "./acp-question-form.css"

type Form = NonNullable<QuestionRequest["form"]>
type Control = "select" | "textarea" | "text" | "number" | "date" | "email" | "url" | "radio" | "checkbox"
const inputTypes = new Set<string>(["text", "number", "date", "email", "url", "radio", "checkbox"])
const htmlTags = new Set(["div", "section", "article", "p", "ul", "ol", "li", "table", "caption", "thead", "tbody", "tfoot",
  "tr", "td", "th", "pre", "code", "blockquote", "fieldset", "legend", "label", "span", "strong", "b", "em", "i", "br", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "figure", "figcaption", "details", "summary"])
const dropTags = new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "audio", "video", "button"])
const svgTags = new Set(["svg", "g", "circle", "ellipse", "rect", "path", "line", "polyline", "polygon", "text", "tspan", "title", "desc"])
const svgAttrs = ["viewBox", "width", "height", "preserveAspectRatio", "d", "points", "x", "y", "dx", "dy", "x1", "y1", "x2", "y2", "cx", "cy",
  "r", "rx", "ry", "transform", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap",
  "stroke-linejoin", "stroke-opacity", "opacity", "font-size", "text-anchor", "dominant-baseline", "aria-label"]
const svgReactNames: Record<string, string> = { "fill-opacity": "fillOpacity", "fill-rule": "fillRule",
  "stroke-width": "strokeWidth", "stroke-dasharray": "strokeDasharray", "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin", "stroke-opacity": "strokeOpacity", "font-size": "fontSize",
  "text-anchor": "textAnchor", "dominant-baseline": "dominantBaseline" }

function imageSource(src?: string | null): string | undefined {
  if (src && (/^https:\/\/[^/\s]+/i.test(src) || /^data:image\/[a-z0-9.+-]+[;,]/i.test(src))) return src
}

function tableRegion(key: string | undefined, children: ReactNode) {
  return <div key={key} className="acp-ask-scroll" role="region" aria-label="Question table" tabIndex={0}>{children}</div>
}

// OMP's plain-text fallback uses pipe-delimited rows, but no GFM separator.
function fallbackMarkdown(message: string) {
  return message.split(/\n{2,}/).map((block) => {
    const lines = block.split("\n")
    const columns = lines[0].trim().replace(/^\||\|$/g, "").split("|").length
    if (lines.length > 1 && columns > 1 && !/^[`~]/.test(lines[0].trim())
      && lines.every((line) => line.trim().replace(/^\||\|$/g, "").split("|").length === columns)
      && !/^\|?\s*:?-+/.test(lines[1].trim())) {
      lines.splice(1, 0, Array.from({ length: columns }, () => "---").join(" | "))
    }
    return lines.join("\n")
  }).join("\n\n")
}

function parseLayout(form: Form, fieldNode: (index: number, control?: Control, titled?: boolean) => ReactNode): ReactNode {
  const html = form.html
  let presentation: ReactNode = undefined
  const placed = new Set<number>()
  if (html && typeof document !== "undefined") {
    // Template contents are inert, including images, until an explicitly allowed element is recreated.
    const template = document.createElement("template")
    template.innerHTML = html
    const root = template.content.querySelector("form")
    if (root) {
      const fields = new Map(form.fields.map((field, index) => [field.key, index]))
      const controls = new Map<Element, number>()
      const controlIDs = new Set<string>()
      for (const element of root.querySelectorAll("input[name],select[name],textarea[name]")) {
        const index = fields.get(element.getAttribute("name") ?? "")
        if (index === undefined || element.closest("svg,template") ||
          (element.localName === "input" && !inputTypes.has(element.getAttribute("type")?.toLowerCase() ?? "text"))) continue
        controls.set(element, index)
        if (element.id) controlIDs.add(element.id)
      }
      function render(node: Node, key: string, title?: string): ReactNode {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent
        if (node.nodeType !== Node.ELEMENT_NODE) return null
        const el = node as Element
        const tag = el.localName
        if (dropTags.has(tag)) return null
        const index = controls.get(el)
        if (index !== undefined) {
          if (placed.has(index)) return null
          placed.add(index)
          const control = (tag === "input" ? el.getAttribute("type")?.toLowerCase() ?? "text" : tag) as Control
          return fieldNode(index, control, title === form.fields[index].question)
        }
        if (el.namespaceURI === "http://www.w3.org/2000/svg") {
          if (!svgTags.has(tag)) return null
          const attrs: Record<string, string> = {}
          for (const attribute of svgAttrs) {
            const value = el.getAttribute(attribute)
            // Only literal paints (including normal color functions), never a resource reference.
            if (value !== null && (!(attribute === "fill" || attribute === "stroke") || /^[\w#.,()%\s-]+$/.test(value) && !/url\s*\(/i.test(value))) {
              attrs[svgReactNames[attribute] ?? attribute] = value
            }
          }
          return createElement(tag, { ...attrs, key }, [...el.childNodes].map((child, i) => render(child, `${key}.${i}`)))
        }
        if (tag === "img") {
          const src = imageSource(el.getAttribute("src"))
          return src ? <img key={key} src={src} alt={el.getAttribute("alt") ?? ""} loading="lazy" referrerPolicy="no-referrer" /> : null
        }
        if (tag === "input" || tag === "select" || tag === "textarea" || tag === "option") return null
        if (tag === "label") {
          const embedded = [...el.querySelectorAll("input[name],select[name],textarea[name]")].filter((element) => controls.has(element))
          // The control is recreated with its schema label, not placed inside an untrusted label.
          if (embedded.length) return embedded.map((child, i) => render(child, `${key}.${i}`, title))
        }
        if (tag === "label" && controlIDs.has(el.getAttribute("for") ?? "")) return null
        const nextTitle = tag === "fieldset" ? el.querySelector(":scope > legend")?.textContent?.trim() : title
        const children = [...el.childNodes].map((child, i) => render(child, `${key}.${i}`, nextTitle))
        if (!htmlTags.has(tag)) return children
        const embedsControl = (tag === "p" || tag === "span") && el.querySelector("input,select,textarea")
        const chosenTag = embedsControl ? "div" : tag === "label" ? "span" : tag
        const attrs: Record<string, string | number> = {}
        if (tag === "th" || tag === "td") for (const span of ["rowSpan", "colSpan"]) {
          const value = Number(el.getAttribute(span.toLowerCase()))
          if (Number.isInteger(value) && value > 0 && value <= 100) attrs[span] = value
        }
        if (tag === "th" && ["row", "col", "rowgroup", "colgroup"].includes(el.getAttribute("scope") ?? "")) attrs.scope = el.getAttribute("scope")!
        if (tag === "ol") {
          const start = el.getAttribute("start")
          if (start && /^-?\d+$/.test(start)) attrs.start = Number(start)
        }
        if (tag === "br" || tag === "hr") return createElement(tag, { key })
        const element = createElement(chosenTag, { ...attrs, key }, children)
        return tag === "table" ? tableRegion(key, element) : element
      }
      presentation = [...root.childNodes].map((child, i) => render(child, `source-${i}`))
    }
  }
  if (presentation === undefined && form.message.trim()) {
    presentation = <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
      a: ({ children }) => <>{children}</>,
      img: ({ src, alt }) => imageSource(src) ? <img src={src} alt={alt || ""} loading="lazy" referrerPolicy="no-referrer" /> : null,
      table: ({ children }) => tableRegion(undefined, <table>{children}</table>)
    }}>{fallbackMarkdown(form.message)}</ReactMarkdown>
  }
  return <>{presentation}{form.fields.map((_, index) => placed.has(index) ? null : fieldNode(index))}</>
}

function Field({ field, index, control, titled, required, copy }: { field: AcpQuestionField; index: number; control?: Control; titled?: boolean; required?: boolean; copy?: NeedsYouCopy }) {
  const id = useId()
  const name = `answer-${index}`
  const defaults: (string | number | boolean | undefined)[] = Array.isArray(field.default) ? field.default : [field.default]
  const defaultOptions = field.options.flatMap(({ value }, i) => defaults.includes(value) ? [String(i)] : [])
  const [chosen, choose] = useState(defaultOptions[0] ?? "")
  const [other, setOther] = useState("")
  const select = useRef<HTMLSelectElement>(null)
  const title = field.question
  const fieldDefault = typeof field.default === "string" || typeof field.default === "number" ? String(field.default) : ""
  const type = control || (field.type === "number" || field.type === "integer" ? "number"
    : field.format === "date" || field.format === "email" || field.format === "url" || field.format === "textarea" ? field.format : "text")
  return <fieldset className="acp-ask-field" aria-label={titled ? title : undefined}>
    {titled ? null : <legend dir="auto">{title}</legend>}
    {field.header && <p dir="auto">{field.header}</p>}
    {field.options.length > 0 ? control === "select" ? <>
      <select ref={select} name={name} aria-label={title} multiple={field.multiple}
        defaultValue={field.multiple ? defaultOptions : defaultOptions[0] ?? ""}>
        {!field.multiple && <option value="">No answer</option>}
        {field.options.map((option, i) => <option key={i} value={String(i)}>{option.label}</option>)}
      </select>
      {field.multiple && <button type="button" className="acp-ask-clear" onClick={() => {
        if (select.current) for (const option of select.current.options) option.selected = false
      }}>Clear selection</button>}
    </> : <>
      <div className="acp-ask-choices">
        {field.options.map((option, i) => <label key={i}>
          {field.multiple ? <input name={name} value={String(i)} type="checkbox" defaultChecked={defaultOptions.includes(String(i))} />
            : <input name={name} value={String(i)} type="radio" required={required} checked={chosen === String(i)} onChange={() => { choose(String(i)); setOther("") }} />}
          <span dir="auto">{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>)}
      </div>
      {!field.multiple && chosen !== "" && <button type="button" className="acp-ask-clear" onClick={() => choose("")}>{copy?.("Clear selection") ?? "Clear selection"}</button>}
    </> : type === "textarea"
      ? <textarea id={id} name={name} aria-label={title} rows={3} defaultValue={fieldDefault} dir="auto" />
      : <input id={id} name={name} aria-label={title} type={type} defaultValue={fieldDefault} dir="auto" />}
    {field.other && <label className="acp-ask-other">
      <span>{copy?.("Other") ?? "Other"}</span>
      <input name={`${name}-other`} type="text" value={other} dir="auto" aria-label={`${title} — ${copy?.("Other") ?? "Other"}`}
        placeholder={field.otherDescription || (copy?.("Type your own answer") ?? "Type your own answer")} onChange={(event) => {
          const value = event.target.value
          setOther(value)
          if (!field.multiple && value.trim()) choose("")
        }} />
    </label>}
  </fieldset>
}

export function AcpQuestionForm({ form, busy, disabled, copy, allowSkip = true, onReply }: {
  form: Form
  busy: boolean
  disabled?: boolean
  copy?: NeedsYouCopy
  allowSkip?: boolean
  onReply: (answers: AcpQuestionAnswer[] | null) => void
}) {
  const terminalApproval = form.presentation === "terminal-approval"
  const t = useMemo(() => copy ?? (terminalApproval ? needsYouCopy(needsYouLocale()) : undefined), [copy, terminalApproval])
  const layout = useMemo(() => {
    const field = (index: number, control?: Control, titled?: boolean) =>
      <Field key={index} field={form.fields[index]} index={index} control={control} titled={titled} required={terminalApproval} copy={t} />
    if (terminalApproval) return <>
      {!copy && <strong className="lk-untrusted">{t?.("UNTRUSTED")}</strong>}
      <p className="acp-ask-approval-context" dir="auto">{form.fields[0]?.question}</p>
      {form.fields.map((_, index) => field(index, undefined, true))}
    </>
    return copy ? <>
      {form.message ? <p className="lk-untrusted-prose" dir="auto">{form.message}</p> : null}
      {form.fields.map((_, index) => field(index))}
    </> : parseLayout(form, field)
  }, [form, copy, t, terminalApproval])
  return <form className="tdw-attention-card acp-ask" aria-label={t?.(terminalApproval ? "Approval" : "Agent questions") ?? "Agent questions"} noValidate={!terminalApproval} onSubmit={(event) => {
    event.preventDefault()
    if (busy || disabled) return
    const data = new FormData(event.currentTarget)
    const answers = form.fields.map((field, index) => {
      const name = `answer-${index}`
      const values = data.getAll(name).flatMap((entry) => {
        if (typeof entry !== "string" || !entry.trim()) return []
        const value = field.options.length ? field.options[Number(entry)]?.value : entry
        return value === undefined ? [] : [value]
      })
      const other = String(data.get(`${name}-other`) ?? "").trim()
      return other ? { values, other } : { values }
    })
    onReply(answers)
  }}>
    <fieldset className="acp-ask-layout" disabled={busy || disabled}>{layout}</fieldset>
    {!terminalApproval && <p className="acp-ask-hint">{copy?.("Answer any fields you want. You can clear a preselected answer.") ?? "Answer any fields you want. You can clear a preselected answer."}</p>}
    <div className="tdw-attention-actions">
      {allowSkip && !terminalApproval ? <button type="button" className="tdw-button secondary" disabled={busy || disabled} onClick={() => onReply(null)}>{copy?.("Skip") ?? "Skip"}</button> : null}
      <button type="submit" className="tdw-button primary" disabled={busy || disabled}>{t?.(busy ? "Sending…" : "Send answer") ?? (busy ? "Sending…" : "Send answer")}</button>
    </div>
  </form>
}

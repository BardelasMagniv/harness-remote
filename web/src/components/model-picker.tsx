import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDownIcon, SearchIcon } from "../Icons"
import type { ModelOption, ModelSelection } from "../types"
import { useTranslator } from "../useTranslator"
import "../model-picker.css"
import { providerIconUrl } from "../harness-icons"

type Props = {
  models: ModelOption[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  loading?: boolean
  placeholder?: string
  compact?: boolean
  /** Touch-first: open on the list, not on a focused search field (which would raise the keyboard);
      a floating magnifier reveals the search on demand. */
  searchOnDemand?: boolean
  /** Shown instead of the placeholder when discovery finished without a usable catalog. */
  unavailableHint?: string
  /** Read-only identity recovered from the current native session; never added to the catalog. */
  currentModel?: ModelSelection | null
}

export type ModelGroup = {
  id: string
  providerID: string
  providerName: string
  modelID: string
  modelName: string
  description?: string
  base: ModelOption
  variants: ModelOption[]
  options: ModelOption[]
}
const MAX_VISIBLE_MODEL_GROUPS = 100
const LK_MODEL_ORDER = import.meta.env.VITE_LK_SHELL === "1"

function providerLabel(group: ModelGroup): string {
  if (LK_MODEL_ORDER && group.providerName === group.providerID) {
    if (group.providerID === "openai-codex") return "OpenAI Codex (subscription)"
    if (group.providerID === "openai") return "OpenAI (API)"
  }
  return group.providerName
}

export function modelOptionKey(model: Pick<ModelOption, "providerID" | "modelID" | "variant">): string {
  return `${model.providerID}|${model.modelID}|${model.variant || ""}`
}

function formatLimit(value?: number): string {
  if (!Number.isFinite(value) || !value) return ""
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`
  if (value >= 1_000) return `${Math.round(value / 100) / 10}k`
  return String(value)
}

function formatPrice(value?: number): string {
  if (!Number.isFinite(value)) return ""
  if (value === 0) return "$0"
  if (value! < 0.01) return `$${value!.toFixed(4)}`
  if (value! < 1) return `$${value!.toFixed(2)}`
  return `$${Math.round(value! * 100) / 100}`
}

export function groupModels(models: ModelOption[]): ModelGroup[] {
  const groups = new Map<string, ModelOption[]>()
  for (const model of models) {
    const key = `${model.providerID}|${model.modelID}`
    const current = groups.get(key) || []
    if (!current.some((candidate) => modelOptionKey(candidate) === modelOptionKey(model))) current.push(model)
    groups.set(key, current)
  }

  return [...groups.entries()].map(([id, options]) => {
    const base = options.find((option) => !option.variant) || options.find((option) => option.isDefault) || options[0]
    // The harness/catalog already advertises variants in its intended order. Preserve that order
    // instead of guessing semantics from variant labels in the UI.
    const variants = options.filter((option) => Boolean(option.variant))
    return {
      id,
      providerID: base.providerID,
      providerName: base.providerName || base.providerID,
      modelID: base.modelID,
      modelName: base.modelName || base.modelID,
      description: base.description,
      base,
      variants,
      options
    }
  }).sort((left, right) => {
    const priority = (group: ModelGroup) => group.options.find((option) => Number.isFinite(option.sortPriority))?.sortPriority
    const leftPriority = priority(left) ?? Number.POSITIVE_INFINITY
    const rightPriority = priority(right) ?? Number.POSITIVE_INFINITY
    if (leftPriority !== rightPriority) return leftPriority - rightPriority
    const leftDefault = left.options.some((option) => option.isDefault) ? 0 : 1
    const rightDefault = right.options.some((option) => option.isDefault) ? 0 : 1
    if (leftDefault !== rightDefault) return leftDefault - rightDefault
    return left.providerName.localeCompare(right.providerName) || left.modelName.localeCompare(right.modelName)
  })
}

export function visibleModelGroups(models: ModelOption[]): ModelGroup[] {
  // ACP `isDefault` marks the model the harness is currently using (the bridge derives it from
  // `currentValue`), not proof that the `default` alias resolves to that same model. Hiding the
  // alias whenever another model is marked would strand the user on an explicit choice with no
  // way back to the harness default, so the alias always stays selectable.
  return groupModels(models)
}

export function orderLkModelGroups(groups: readonly ModelGroup[]): ModelGroup[] {
  const anthropic: ModelGroup[] = []
  const codexSubscription: ModelGroup[] = []
  const openAI: ModelGroup[] = []
  const rest: ModelGroup[] = []
  for (const group of groups) {
    const id = group.providerID.toLowerCase()
    if (id === "claude" || id === "anthropic" || id.startsWith("anthropic-")) anthropic.push(group)
    // The `anthropic` ACP identity does not distinguish how it was authenticated.
    // `openai-codex` and the native Codex harness explicitly identify a subscription.
    else if (id === "openai-codex" || id === "codex") codexSubscription.push(group)
    else if (id === "openai" || id.startsWith("openai-")) openAI.push(group)
    else rest.push(group)
  }
  return anthropic.concat(codexSubscription, openAI, rest)
}

export function filterModelGroups(groups: ModelGroup[], query: string, freeOnly = false): ModelGroup[] {
  const needle = query.trim().toLowerCase()
  const candidates = freeOnly
    ? groups.filter((group) => group.options.some((option) => option.isFree === true))
    : groups
  if (!needle) return candidates
  return candidates.filter((group) => `${group.providerName} ${group.providerID} ${group.modelName} ${group.modelID} ${group.description || ""} ${group.variants.map((variant) => variant.variant).join(" ")}`.toLowerCase().includes(needle))
}

function ModelBadges({ group }: { group: ModelGroup }) {
  const metadata = group.options.find((option) => option.isDefault) || group.base
  const context = formatLimit(metadata.contextLimit)
  const inputCost = formatPrice(metadata.inputCost)
  const outputCost = formatPrice(metadata.outputCost)
  const explicitlyPaid = metadata.isFree === false || (Number(metadata.inputCost) > 0 || Number(metadata.outputCost) > 0)

  return (
    <span className="tdw-model-badges">
      {group.options.some((option) => option.isDefault) ? <b className="default">Default</b> : null}
      {metadata.isFree === true ? <b className="free">Free</b> : explicitlyPaid ? <b>Paid</b> : null}
      {metadata.status && metadata.status !== "active" ? <b>{metadata.status}</b> : null}
      {context ? <b>{context} ctx</b> : null}
      {inputCost || outputCost ? <b title="Catalog pricing">{inputCost || "?"} in · {outputCost || "?"} out</b> : null}
    </span>
  )
}

export function ModelPicker({ models, value, onChange, disabled = false, loading = false, placeholder = "Choose model", compact = false, searchOnDemand = false, unavailableHint, currentModel }: Props) {
  const t = useTranslator()
  const [open, setOpen] = useState(false)
  const [searchShown, setSearchShown] = useState(!searchOnDemand)
  const [query, setQuery] = useState("")
  const [freeOnly, setFreeOnly] = useState(false)
  const [visibleLimit, setVisibleLimit] = useState(MAX_VISIBLE_MODEL_GROUPS)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => {
    const sorted = visibleModelGroups(models)
    return LK_MODEL_ORDER ? orderLkModelGroups(sorted) : sorted
  }, [models])
  const freeCount = useMemo(
    () => groups.filter((group) => group.options.some((option) => option.isFree === true)).length,
    [groups]
  )
  const selected = models.find((model) => modelOptionKey(model) === value)
  // A native session can report its current model even after that model disappears from the live
  // catalog. Show that identity only while it is still the current selection (or the picker has no
  // selectable value); it remains read-only and can never be sent as an unverified catalog choice.
  const nativeCurrent = currentModel && (!value || modelOptionKey(currentModel) === value) ? currentModel : null
  const displayModel = selected || nativeCurrent

  const filtered = useMemo(() => filterModelGroups(groups, query, freeOnly), [freeOnly, groups, query])
  const visibleGroups = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit])

  const providers = useMemo(() => {
    const result = new Map<string, ModelGroup[]>()
    for (const group of visibleGroups) {
      const key = group.providerID
      const providerModels = result.get(key)
      if (providerModels) providerModels.push(group)
      else result.set(key, [group])
    }
    return [...result.entries()]
  }, [visibleGroups])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    const timer = window.setTimeout(() => { if (searchShown) searchRef.current?.focus() }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setQuery("")
      setSearchShown(!searchOnDemand)
    }
  }, [open, searchOnDemand])
  useEffect(() => {
    if (freeOnly && freeCount === 0) setFreeOnly(false)
  }, [freeCount, freeOnly])


  function choose(next: ModelOption) {
    onChange(modelOptionKey(next))
    setOpen(false)
  }

  // A disabled control with a "Choose model" label reads as broken. When discovery finished and the
  // catalog is empty the conversation still starts — on the harness-native default — so say that
  // instead of leaving a dead dropdown with no explanation.
  const empty = !loading && models.length === 0
  const hint = nativeCurrent
    ? "This native session's current model is known, but it is unavailable in the current model catalog and cannot be selected."
    : unavailableHint || "No model catalog is available for this coding agent. The harness default will be used."
  const displayModelName = selected?.modelName || nativeCurrent?.modelID
  const triggerLabel = loading
    ? t("composer.loadingModels")
    : empty
      ? displayModelName || "Harness default"
      : displayModelName || placeholder

  return (
    <div className={`tdw-model-picker${compact ? " compact" : ""}${open ? " open" : ""}${empty ? " unavailable" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="tdw-model-trigger"
        disabled={disabled || loading || empty}
        title={empty ? hint : undefined}
        onClick={(event) => {
          event.preventDefault()
          setOpen((current) => !current)
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={loading || undefined}
      >
        <span className="tdw-model-trigger-copy">
          <strong>{triggerLabel}{!loading && !selected && nativeCurrent?.variant ? ` · ${nativeCurrent.variant}` : ""}</strong>
          {!loading && Boolean(displayModel) ? <small>{selected?.providerName || displayModel?.providerID}{displayModel?.variant ? ` · ${displayModel.variant}` : ""}</small> : null}
          {empty ? <small>{nativeCurrent ? "Current native model · unavailable in catalog" : "Chosen by the coding agent"}</small> : null}
        </span>
        <span className="tdw-model-chevron" aria-hidden="true"><ChevronDownIcon size={13} /></span>
      </button>

      {open ? (
        <div className="tdw-model-popover" role="listbox" aria-label="Models">
          {searchShown ? (
            <div className="tdw-model-search-wrap">
              <span aria-hidden="true">⌕</span>
              <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search model, provider, variant…" spellCheck={false} />
              <kbd>{filtered.length}</kbd>
            </div>
          ) : (
            <button
              type="button"
              className="tdw-model-search-fab"
              aria-label={t("card.searchModels")}
              title={t("card.searchModels")}
              onClick={(event) => {
                event.preventDefault()
                setSearchShown(true)
                window.setTimeout(() => searchRef.current?.focus(), 0)
              }}
            >
              <SearchIcon size={18} />
            </button>
          )}
          {freeCount > 0 ? (
            <div className="tdw-model-filter-row">
              <button type="button" className={freeOnly ? "active" : ""} onClick={() => setFreeOnly((current) => !current)} aria-pressed={freeOnly}>
                Free <b>{freeCount}</b>
              </button>
              <span>{freeOnly ? "Showing catalog-confirmed free models" : "Free and paid models"}</span>
            </div>
          ) : null}
          <div className="tdw-model-results">
            {providers.length === 0 ? <div className="tdw-model-empty"><strong>No models found</strong><span>Try another model name, provider or variant.</span></div> : providers.map(([provider, providerModels]) => (
              <section className="tdw-model-provider" key={provider}>
                <header>{providerIconUrl(provider) ? <img className="tdw-model-provider-icon" src={providerIconUrl(provider)} alt="" /> : null}<strong>{providerLabel(providerModels[0])}</strong><span>{providerModels.length} model{providerModels.length === 1 ? "" : "s"}</span></header>
                {providerModels.map((group) => {
                  const baseSelected = selected && selected.providerID === group.providerID && selected.modelID === group.modelID && !selected.variant
                  return (
                    <div className={`tdw-model-row${selected && selected.providerID === group.providerID && selected.modelID === group.modelID ? " selected-family" : ""}`} key={group.id}>
                      <button
                        type="button"
                        className={`tdw-model-main${baseSelected ? " selected" : ""}`}
                        onClick={(event) => {
                          event.preventDefault()
                          choose(group.base)
                        }}
                      >
                        <span className="tdw-model-copy">
                          <span className="tdw-model-name"><strong>{group.modelName}</strong><code>{group.modelID}</code></span>
                          {group.description ? <small>{group.description}</small> : null}
                          <ModelBadges group={group} />
                        </span>
                        <span className="tdw-model-check" aria-hidden="true">{baseSelected ? "✓" : ""}</span>
                      </button>
                      {group.variants.length ? (
                        <div className="tdw-model-variants" aria-label={`${group.modelName} variants`}>
                          <span>Reasoning / variant</span>
                          {group.variants.map((variant) => (
                            <button
                              type="button"
                              className={modelOptionKey(variant) === value ? "selected" : ""}
                              onClick={(event) => {
                                event.preventDefault()
                                choose(variant)
                              }}
                              key={modelOptionKey(variant)}
                            >
                              {variant.variant}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </section>
            ))}
            {LK_MODEL_ORDER && visibleGroups.length < filtered.length ? <button type="button" className="lk-secondary"
              onClick={() => setVisibleLimit((count) => count + MAX_VISIBLE_MODEL_GROUPS)}>Show more models</button> : null}
          </div>
          <footer>
            Showing {visibleGroups.length}{visibleGroups.length < filtered.length ? ` of ${filtered.length}` : ""} base models from {providers.length} provider{providers.length === 1 ? "" : "s"}.
            {visibleGroups.length < filtered.length && !LK_MODEL_ORDER ? " Refine the search to see more." : " Variants stay grouped with their model."}
          </footer>
        </div>
      ) : null}
    </div>
  )
}

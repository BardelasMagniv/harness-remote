import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

// Managed OpenCode may need a lazy host start before its provider inventory is available. ACP
// adapters may need a first npx launch, authentication and one technical Session.
export const MODEL_CATALOG_TIMEOUT_MS = 30_000
export const ACP_MODEL_CATALOG_TIMEOUT_MS = 90_000
export const HTTP_MODEL_CATALOG_TTL_MS = 30_000
const ACP_VARIANT_PROBE_BUDGET_MS = 10_000
const ACP_VARIANT_REQUEST_TIMEOUT_MS = 2_000

function withTimeout(promise, timeoutMs, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Split a native ACP model value into the `provider/model` shape the app uses.
 *
 * Most adapters use `/`, but DeepSeek Harness names a selection `deepseek-official::deepseek-flash`.
 * `::` is checked first so a provider or model id that itself contains `/` still splits at the
 * separator the adapter actually chose.
 */
export function splitAcpModelValue(value, fallbackProviderID) {
  for (const separator of ["::", "/"]) {
    const index = value.indexOf(separator)
    if (index > 0) return { providerID: value.slice(0, index), modelID: value.slice(index + separator.length) }
  }
  return { providerID: fallbackProviderID, modelID: value }
}

function splitModelValue(value, fallbackProviderID) {
  return splitAcpModelValue(value, fallbackProviderID)
}

function finiteNumber(value) {
  return Number.isFinite(value) ? Number(value) : undefined
}

function variantNames(model) {
  if (Array.isArray(model?.variants)) {
    return model.variants.flatMap((variant) => typeof variant === "string"
      ? variant ? [variant] : []
      : variant && typeof variant.id === "string" && variant.id ? [variant.id] : [])
  }
  if (model?.variants && typeof model.variants === "object") return Object.keys(model.variants)
  return []
}

function pricingMetadata(model) {
  const rawCosts = Array.isArray(model?.cost) ? model.cost : model?.cost && typeof model.cost === "object" ? [model.cost] : []
  const first = rawCosts.find((cost) => cost && typeof cost === "object")
  const inputCost = finiteNumber(first?.input)
  const outputCost = finiteNumber(first?.output)
  const explicitFree = model?.free === true || model?.isFree === true
  const hasKnownTokenCost = inputCost !== undefined || outputCost !== undefined
  const allAdvertisedTokenCostsZero = rawCosts.length > 0 && rawCosts.every((cost) => {
    if (!cost || typeof cost !== "object") return false
    const input = finiteNumber(cost.input)
    const output = finiteNumber(cost.output)
    return input !== undefined && output !== undefined && input === 0 && output === 0
  })
  const anyPositiveTokenCost = rawCosts.some((cost) => Number(cost?.input) > 0 || Number(cost?.output) > 0)
  return {
    ...(inputCost !== undefined ? { inputCost } : {}),
    ...(outputCost !== undefined ? { outputCost } : {}),
    ...(explicitFree || allAdvertisedTokenCostsZero ? { isFree: true } : anyPositiveTokenCost || hasKnownTokenCost ? { isFree: false } : {})
  }
}

function dedupeModels(models) {
  const seen = new Set()
  return models.filter((model) => {
    const key = `${model.providerID}|${model.modelID}|${model.variant || ""}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function modelValueIsExcluded(value, prefixes = []) {
  if (typeof value !== "string") return false
  return prefixes.some((prefix) => value === prefix || value.startsWith(`${prefix}/`) || value.startsWith(`${prefix}::`))
}

export function splitInlineAcpModelVariant(value, option, variantValues = []) {
  if (typeof value !== "string" || !variantValues.length) return undefined
  const boundary = value.lastIndexOf("/")
  if (boundary <= 0) return undefined
  const variant = value.slice(boundary + 1)
  const modelValue = value.slice(0, boundary)
  if (!variantValues.includes(variant)) return undefined
  if (!option?.options?.some((candidate) => candidate?.value === modelValue)) return undefined
  return { modelValue, variant, variantValue: value }
}

/** Convert either modern ACP config options or the legacy session model list to model options. */
export function modelConfigOptionFromSessionResponse(response) {
  const options = Array.isArray(response?.configOptions) ? response.configOptions : []
  if (options.some((option) => option?.id === "model")) return options
  const models = response?.models
  if (!Array.isArray(models?.availableModels)) return options
  return [...options, {
    id: "model",
    currentValue: models.currentModelId,
    options: models.availableModels.flatMap((model) => {
      if (!model || typeof model.modelId !== "string" || !model.modelId) return []
      return [{
        value: model.modelId,
        ...(typeof model.name === "string" ? { name: model.name } : {}),
        ...(typeof model.description === "string" ? { description: model.description } : {})
      }]
    })
  }]
}

/** Resolve a normalized catalog selection back to the exact value accepted by ACP. */
export function modelValueForSelection(model, option, fallbackProviderID) {
  if (!model || !option || !Array.isArray(option.options)) return undefined
  if (model.variant) {
    return typeof model.variantValue === "string"
      && option.options.some((candidate) => candidate?.value === model.variantValue)
      ? model.variantValue
      : undefined
  }
  const wanted = {
    providerID: model.providerID === fallbackProviderID ? fallbackProviderID : model.providerID,
    modelID: model.modelID
  }
  return option.options.find((candidate) => {
    if (typeof candidate?.value !== "string") return false
    const selectable = selectableAcpModelValue(candidate.value, option, fallbackProviderID)
    const parsed = splitModelValue(selectable, fallbackProviderID)
    return parsed.providerID === wanted.providerID && parsed.modelID === wanted.modelID
  })?.value
}

/**
 * Some adapters flatten one model and its reasoning choices into sibling values such as
 * `provider/model`, `provider/model/low`, `provider/model/high`. Normalize these as one model.
 */
export function normalizedAcpModelCandidates(option, excludedValuePrefixes = [], inlineVariantValues = [], providerOrder = []) {
  if (!option || !Array.isArray(option.options)) return []
  const groups = new Map()
  for (const candidate of option.options) {
    if (typeof candidate?.value !== "string" || !candidate.value || candidate.disabled === true) continue
    if (modelValueIsExcluded(candidate.value, excludedValuePrefixes)) continue
    const inline = splitInlineAcpModelVariant(candidate.value, option, inlineVariantValues)
    const modelValue = inline?.modelValue ?? candidate.value
    const group = groups.get(modelValue) ?? { base: undefined, variants: [], index: groups.size }
    if (inline) group.variants.push({ candidate, ...inline })
    else group.base = candidate
    groups.set(modelValue, group)
  }
  const rank = (modelValue) => {
    const { providerID } = splitModelValue(modelValue, "")
    const index = providerOrder.indexOf(providerID)
    return index < 0 ? undefined : index
  }
  return [...groups.entries()]
    .filter(([, group]) => group.base)
    .sort(([left, a], [right, b]) =>
      (rank(left) ?? Number.MAX_SAFE_INTEGER) - (rank(right) ?? Number.MAX_SAFE_INTEGER) || a.index - b.index
    )
    .flatMap(([modelValue, group]) => {
      const priority = rank(modelValue)
      const base = {
        ...group.base,
        currentValue: option.currentValue === modelValue,
        ...(Number.isFinite(priority) ? { sortPriority: priority } : {})
      }
      return [base, ...group.variants.map(({ candidate, variant, variantValue }) => ({
        ...candidate,
        value: modelValue,
        name: group.base.name ?? modelValue,
        variant,
        variantValue,
        currentValue: option.currentValue === variantValue,
        ...(Number.isFinite(priority) ? { sortPriority: priority } : {})
      }))]
    })
}

export function selectableAcpModelValue(value, option, providerID) {
  if (providerID !== "claude" || !/^claude-[a-z0-9._-]+\[1m\]$/i.test(value)) return value
  const bare = value.replace(/\[1m\]$/i, "")
  // Current Claude ACP can advertise a lone canonical 1M id (Fable) with the context decoration
  // even though session/set_config_option accepts and canonicalizes the undecorated id. The bare
  // form also round-trips through older Sessions. If both rows exist, however, the suffix carries
  // real picker meaning and must remain so the two selectable context lanes do not collapse.
  const hasBareSibling = option?.options?.some((candidate) =>
    typeof candidate?.value === "string" && candidate.value.toLowerCase() === bare.toLowerCase()
  )
  return hasBareSibling ? value : bare
}

function modelFromConfigCandidate(candidate, option, fallbackProviderID, providerLabels = {}) {
  if (typeof candidate?.value !== "string" || !candidate.value || candidate.disabled === true) return undefined
  const selectableValue = selectableAcpModelValue(candidate.value, option, fallbackProviderID)
  const { providerID, modelID } = splitModelValue(selectableValue, fallbackProviderID)
  if (!providerID || !modelID) return undefined
  return {
    providerID,
    providerName: candidate.providerName || providerLabels[providerID] || providerID,
    modelID,
    modelName: candidate.name ?? modelID,
    description: candidate.description || undefined,
    status: typeof candidate.status === "string" ? candidate.status : undefined,
    isFree: typeof candidate.free === "boolean" ? candidate.free : typeof candidate.isFree === "boolean" ? candidate.isFree : undefined,
    isDefault: typeof candidate.currentValue === "boolean"
      ? candidate.currentValue
      : selectableValue === selectableAcpModelValue(option.currentValue, option, fallbackProviderID),
    ...(candidate.variant ? {
      variant: candidate.variant,
      variantConfigId: "model",
      variantValue: candidate.variantValue
    } : {}),
    ...(Number.isFinite(candidate.sortPriority) ? { sortPriority: candidate.sortPriority } : {})
  }
}

export function modelsFromConfigOptions(configOptions, fallbackProviderID, excludedValuePrefixes = [], { inlineVariantValues = [], providerOrder = [], providerLabels = {} } = {}) {
  const option = configOptions?.find((item) => item?.id === "model")
  if (!option || !Array.isArray(option.options)) return []
  return dedupeModels(normalizedAcpModelCandidates(option, excludedValuePrefixes, inlineVariantValues, providerOrder).flatMap((candidate) => {
    const model = modelFromConfigCandidate(candidate, option, fallbackProviderID, providerLabels)
    return model ? [model] : []
  }))
}

export function modelsFromProvidersResponse(payload) {
  const providers = Array.isArray(payload?.providers) ? payload.providers : []
  const models = providers.flatMap((provider) => {
    if (!provider || typeof provider.id !== "string" || !provider.models || typeof provider.models !== "object") return []
    const defaultModel = payload?.default?.[provider.id]
    return Object.entries(provider.models).flatMap(([key, model]) => {
      if (!model || typeof model !== "object" || model.enabled === false) return []
      const modelID = typeof model.id === "string" && model.id ? model.id : key
      const base = {
        providerID: provider.id,
        providerName: typeof provider.name === "string" && provider.name ? provider.name : provider.id,
        modelID,
        modelName: typeof model.name === "string" && model.name ? model.name : modelID,
        description: typeof model.description === "string" && model.description ? model.description : undefined,
        status: typeof model.status === "string" ? model.status : undefined,
        contextLimit: Number.isFinite(model.limit?.context) ? model.limit.context : undefined,
        outputLimit: Number.isFinite(model.limit?.output) ? model.limit.output : undefined,
        tools: Boolean(model.capabilities?.toolcall || model.capabilities?.tools),
        attachments: Boolean(model.capabilities?.attachment),
        isDefault: defaultModel === key || defaultModel === modelID,
        ...pricingMetadata(model)
      }
      const variants = variantNames(model)
      return [base, ...variants.map((variant) => ({ ...base, variant, isDefault: false }))]
    })
  })
  return dedupeModels(models)
}

/** OpenCode's runtime provider inventory is the same source its native model command resolves. */
export function modelsFromRuntimeProvidersResponse(payload) {
  const all = Array.isArray(payload?.all) ? payload.all : []
  const hasConnectedInventory = Array.isArray(payload?.connected)
  const connected = new Set(hasConnectedInventory ? payload.connected.filter((value) => typeof value === "string") : [])
  const providers = hasConnectedInventory
    ? all.filter((provider) => provider && typeof provider.id === "string" && connected.has(provider.id))
    : all
  return modelsFromProvidersResponse({ providers, default: payload?.default })
}

function sameModel(left, right) {
  return left.providerID === right.providerID && left.modelID === right.modelID && (left.variant ?? "") === (right.variant ?? "")
}

function authorization(username, password) {
  if (!username && !password) return undefined
  return `Basic ${Buffer.from(`${username ?? ""}:${password ?? ""}`).toString("base64")}`
}

function httpHost(host) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
}

function catalogAge(refreshedAt) {
  const value = Date.parse(refreshedAt ?? "")
  return Number.isFinite(value) ? Math.max(0, Date.now() - value) : null
}

export class CachedCatalog {
  cache = []
  refreshedAt = null
  lastAttemptAt = null
  lastError = null
  inFlight = null

  result(models, stale = false, error) {
    return { models, stale, refreshedAt: this.refreshedAt, ...(error ? { error } : {}) }
  }

  remember(models) {
    this.cache = models
    this.refreshedAt = new Date().toISOString()
    this.lastError = null
    return this.result(models, false)
  }

  clear() {
    this.cache = []
    this.refreshedAt = null
  }

  stale(error) {
    this.lastError = error instanceof Error ? error.message : String(error)
    if (!this.cache.length) throw error
    return this.result(this.cache, true, this.lastError)
  }

  resolveResult(result, model) {
    if (!model) return null
    const candidate = result.models.find((item) => sameModel(item, model))
    if (!candidate) {
      const suffix = model.variant ? ` (${model.variant})` : ""
      const error = new Error(`Selected model is no longer available: ${model.providerID}/${model.modelID}${suffix}`)
      error.code = "model_unavailable"
      throw error
    }
    return candidate
  }

  diagnosticsBase(source) {
    return {
      source,
      cachedModels: this.cache.length,
      refreshedAt: this.refreshedAt,
      ageMs: catalogAge(this.refreshedAt),
      inFlight: Boolean(this.inFlight),
      lastAttemptAt: this.lastAttemptAt,
      lastError: this.lastError
    }
  }
}

export class AcpAgentModelCatalog extends CachedCatalog {
  constructor({
    agent,
    agentID,
    directory,
    stateDirectory,
    timeoutMs = ACP_MODEL_CATALOG_TIMEOUT_MS,
    variantConfigIDs = [],
    excludedModelValuePrefixes = [],
    inlineModelVariantValues = [],
    modelProviderOrder = [],
    modelProviderLabels = {},
    cleanupSession,
    releaseAfterRefresh = false
  }) {
    super()
    this.agent = agent
    this.agentID = agentID
    this.directory = directory
    this.timeoutMs = timeoutMs
    this.variantConfigIDs = [...new Set(variantConfigIDs.filter((value) => typeof value === "string" && value))]
    this.excludedModelValuePrefixes = [...new Set(excludedModelValuePrefixes)]
    this.inlineModelVariantValues = [...new Set(inlineModelVariantValues)]
    this.modelProviderOrder = [...new Set(modelProviderOrder)]
    this.modelProviderLabels = { ...modelProviderLabels }
    this.cleanupSession = typeof cleanupSession === "function" ? cleanupSession : undefined
    this.releaseAfterRefresh = releaseAfterRefresh
    this.stateFile = path.join(stateDirectory, `model-catalog-${agentID}.json`)
    this.sessionID = undefined
    this.stateLoaded = false
    this.hiddenSessionIDs = new Set()
    this.phase = "idle"
    this.variantProbe = { total: 0, completed: 0, incomplete: false, lastError: null }
    this.variantModelsProbed = new Set()
    this.catalogOperation = Promise.resolve()
    this.cleanupError = null
    this.onAgentExit = (error) => {
      this.lastError = error instanceof Error ? error.message : String(error ?? "adapter exited")
      this.sessionID = undefined
      this.sessionOptions = undefined
      this.phase = "stopped"
      this.clear()
    }
    this.agent.on?.("exit", this.onAgentExit)
  }

  #remaining(deadline, phase) {
    const remaining = deadline - Date.now()
    if (remaining > 0) return remaining
    const error = new Error(`Agent ${this.agentID} model discovery timed out during ${phase} after ${this.timeoutMs}ms`)
    error.code = "model_catalog_timeout"
    throw error
  }

  async #loadState() {
    if (this.stateLoaded) return
    this.stateLoaded = true
    try {
      const state = JSON.parse(await readFile(this.stateFile, "utf8"))
      const sessionIDs = state?.version === 2 && Array.isArray(state.sessionIDs)
        ? state.sessionIDs
        : state?.version === 1 && typeof state.sessionID === "string"
          ? [state.sessionID]
          : []
      for (const sessionID of sessionIDs) {
        if (typeof sessionID === "string" && sessionID) this.hiddenSessionIDs.add(sessionID)
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error
    }
  }

  async preloadState() {
    await this.#loadState()
    return this.hiddenSessionIDs
  }

  async #saveState() {
    await mkdir(path.dirname(this.stateFile), { recursive: true })
    await writeFile(this.stateFile, JSON.stringify({
      version: 2,
      sessionIDs: [...this.hiddenSessionIDs],
      directory: this.directory
    }), { mode: 0o600 })
  }

  async #newCatalogSession(deadline) {
    const created = await this.agent.request(
      "session/new",
      { cwd: this.directory, mcpServers: [] },
      this.#remaining(deadline, "technical Session creation")
    )
    if (!created?.sessionId) throw new Error(`Agent ${this.agentID} did not return a catalog session id`)
    this.sessionID = created.sessionId
    this.hiddenSessionIDs.add(created.sessionId)
    await this.#saveState()
    this.sessionOptions = modelConfigOptionFromSessionResponse(created)
    return this.sessionOptions
  }

  async #refreshOptions(deadline) {
    this.phase = "starting-adapter"
    await this.agent.start(this.#remaining(deadline, "adapter startup"))
    this.phase = "loading-state"
    await this.#loadState()
    // A historical ACP Session can legitimately retain the model options it was created with.
    // Reusing it across daemon restarts therefore turns removed models into a permanent catalog.
    // Old ids are loaded only so those technical Sessions stay hidden. Discovery starts from one
    // fresh prompt-less Session for the current adapter process.
    this.phase = "creating-session"
    return this.#newCatalogSession(deadline)
  }

  #variantOptions(base, options) {
    const option = this.variantConfigIDs
      .map((id) => options.find((item) => item?.id === id))
      .find((item) => item && Array.isArray(item.options))
    return (option?.options ?? [])
      .filter((candidate) => typeof candidate?.value === "string" && candidate.value && candidate.disabled !== true)
      .map((candidate) => ({
        ...base,
        variant: candidate.value,
        variantName: candidate.name || candidate.value,
        variantConfigId: option.id,
        isDefault: false
      }))
  }

  #modelKey(model) { return JSON.stringify([model.providerID, model.modelID]) }

  #setCatalogModel(value, timeout) {
    return this.agent.request("session/set_config_option", {
      sessionId: this.sessionID,
      configId: "model",
      value
    }, timeout)
  }

  async #probeVariants(baseModels, configOptions, catalogDeadline) {
    const modelOption = configOptions?.find((item) => item?.id === "model")
    if (!baseModels.length || !this.variantConfigIDs.length || !this.sessionID || !modelOption || !Array.isArray(modelOption.options)) {
      this.variantProbe = { total: 0, completed: 0, incomplete: false, lastError: null }
      return baseModels
    }

    const candidates = normalizedAcpModelCandidates(
      modelOption,
      this.excludedModelValuePrefixes,
      this.inlineModelVariantValues,
      this.modelProviderOrder
    ).filter((candidate) => !candidate.variant && modelFromConfigCandidate(candidate, modelOption, this.agentID, this.modelProviderLabels))
    const originalModel = modelOption.currentValue
    const ordered = candidates.sort((left, right) =>
      Number(right.value === originalModel) - Number(left.value === originalModel))
    const probeDeadline = Math.min(catalogDeadline, Date.now() + ACP_VARIANT_PROBE_BUDGET_MS)
    const variants = []
    let currentModel = originalModel
    this.variantProbe = { total: ordered.length, completed: 0, incomplete: false, lastError: null }

    for (const rawModel of ordered) {
      const base = modelFromConfigCandidate(rawModel, modelOption, this.agentID, this.modelProviderLabels)
      if (!base) continue
      let effectiveOptions = configOptions
      if (rawModel.value !== currentModel) {
        const remaining = probeDeadline - Date.now()
        if (remaining <= 0) {
          this.variantProbe.incomplete = true
          break
        }
        try {
          const changed = await this.#setCatalogModel(rawModel.value, Math.min(ACP_VARIANT_REQUEST_TIMEOUT_MS, remaining))
          currentModel = rawModel.value
          // A reply without the newly selected model's options is not evidence: never copy
          // the original model's reasoning controls onto another model.
          if (!Array.isArray(changed?.configOptions)) throw new Error("ACP model switch did not return config options")
          effectiveOptions = changed.configOptions
        } catch (error) {
          this.variantProbe.incomplete = true
          this.variantProbe.lastError = error instanceof Error ? error.message : String(error)
          this.variantProbe.completed += 1
          continue
        }
      }
      variants.push(...this.#variantOptions(base, effectiveOptions))
      this.variantModelsProbed.add(this.#modelKey(base))
      this.variantProbe.completed += 1
    }

    if (this.variantProbe.completed < this.variantProbe.total) this.variantProbe.incomplete = true
    // Some harnesses derive the default model of a new Session from the last selected model
    // anywhere on the machine. DSH does exactly that, so leaving this technical Session on the last
    // probed model silently made DeepSeek V4 Pro the default after a catalog refresh. Restore the
    // original selection; a failed restore only costs a diagnostic, because discovery already
    // succeeded and the technical Session is closed afterwards.
    if (typeof originalModel === "string" && originalModel && currentModel !== originalModel) {
      try {
        await this.#setCatalogModel(originalModel, ACP_VARIANT_REQUEST_TIMEOUT_MS)
      } catch (error) {
        this.variantProbe.lastError = error instanceof Error ? error.message : String(error)
        this.sessionOptions = undefined
      }
    }
    return dedupeModels([...baseModels, ...variants])
  }

  async #refreshCatalog() {
    this.lastAttemptAt = new Date().toISOString()
    const deadline = Date.now() + this.timeoutMs
    this.variantProbe = { total: 0, completed: 0, incomplete: false, lastError: null }
    this.variantModelsProbed.clear()
    try {
      const options = await this.#refreshOptions(deadline)
      const baseModels = modelsFromConfigOptions(options, this.agentID, this.excludedModelValuePrefixes, {
        inlineVariantValues: this.inlineModelVariantValues,
        providerOrder: this.modelProviderOrder,
        providerLabels: this.modelProviderLabels
      })
      if (!baseModels.length) throw new Error(`Agent ${this.agentID} did not advertise any models`)
      this.phase = "probing-variants"
      // Base membership is the required result. Variant enrichment is bounded and may stop early;
      // a slow optional reasoning control must never make an otherwise valid catalog unusable.
      const models = await this.#probeVariants(baseModels, options, deadline)
      this.phase = "ready"
      // Save the successful catalog snapshot before best-effort deletion of this prompt-less
      // technical Session. Cleanup failures are diagnostics and must not discard the snapshot.
      return this.remember(models)
    } catch (error) {
      this.phase = "error"
      throw error
    } finally {
      if (this.releaseAfterRefresh) await this.agent.close?.()
      await this.#cleanupTechnicalSession()
    }
  }

  // All mutations of the hidden catalog Session (including explicit refresh) share one queue.
  // Concurrent model picks cannot read each other's controls or leave the test Session switched.
  #queueCatalogOperation(run) {
    const result = this.catalogOperation.then(run)
    this.catalogOperation = result.then(() => {}, () => {})
    return result
  }

  async #discoverModelVariants(model) {
    const matching = () => this.cache.filter((item) => item.providerID === model.providerID && item.modelID === model.modelID)
    const models = matching()
    const base = models.find((item) => !item.variant)
    const key = this.#modelKey(model)
    if (!base || !this.variantProbe.incomplete || this.variantModelsProbed.has(key)) return this.result(models)

    const deadline = Date.now() + this.timeoutMs
    const opened = !this.sessionID || !this.sessionOptions
    try {
      const originalOptions = opened ? await this.#refreshOptions(deadline) : this.sessionOptions
      const option = originalOptions?.find((item) => item?.id === "model")
      const value = modelValueForSelection(base, option, this.agentID)
      if (!value) return this.result(models)
      const original = option.currentValue
      let variants
      try {
        const options = original === value
          ? originalOptions
          : (await this.#setCatalogModel(value, ACP_VARIANT_REQUEST_TIMEOUT_MS))?.configOptions
        if (!Array.isArray(options)) throw new Error("ACP model switch did not return config options")
        variants = this.#variantOptions(base, options)
      } finally {
        if (original && original !== value) {
          try {
            await this.#setCatalogModel(original, ACP_VARIANT_REQUEST_TIMEOUT_MS)
          } catch (error) {
            this.variantProbe.lastError = error instanceof Error ? error.message : String(error)
            this.sessionOptions = undefined
          }
        }
      }
      this.cache = dedupeModels([...this.cache, ...variants])
      this.variantModelsProbed.add(key)
      return this.result(matching())
    } finally {
      if (opened) {
        if (this.releaseAfterRefresh) await this.agent.close?.()
        await this.#cleanupTechnicalSession()
      }
    }
  }

  async #cleanupTechnicalSession() {
    const sessionID = this.sessionID
    if (!this.cleanupSession || !sessionID) return
    try {
      await this.cleanupSession({ sessionID, directory: this.directory })
      this.hiddenSessionIDs.delete(sessionID)
      this.sessionID = undefined
      this.cleanupError = null
      try {
        await this.#saveState()
      } catch (error) {
        this.cleanupError = error instanceof Error ? error.message : String(error)
      }
    } catch (error) {
      this.cleanupError = error instanceof Error ? error.message : String(error)
    }
  }

  async list({ allowStale = true, refresh = false, model } = {}) {
    if (model) {
      await this.list({ allowStale: false, refresh })
      return this.#queueCatalogOperation(() => this.#discoverModelVariants(model))
    }
    const result = (catalog) => this.variantProbe.incomplete ? { ...catalog, variantsOnDemand: true } : catalog
    // One fresh technical Session per adapter lifetime avoids stale cross-restart configOptions and
    // unbounded Session creation on ordinary picker opens. Explicit diagnostics may request refresh.
    if (!refresh && this.cache.length) return result(this.result(this.cache, false))
    if (!this.inFlight) {
      const operation = this.#queueCatalogOperation(() => this.#refreshCatalog())
      let wrapped
      wrapped = operation.finally(() => {
        if (this.inFlight === wrapped) this.inFlight = null
      })
      this.inFlight = wrapped
    }
    try {
      return result(await this.inFlight)
    } catch (error) {
      if (allowStale) return result(this.stale(error))
      this.lastError = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  async resolve(model) {
    const catalog = await this.list({ allowStale: false })
    if (model?.variant && catalog.variantsOnDemand && !catalog.models.some((item) => sameModel(item, model))) {
      return this.resolveResult(await this.list({ model }), model)
    }
    return this.resolveResult(catalog, model)
  }
  async validate(model) { await this.resolve(model) }
  diagnostics() {
    return {
      ...this.diagnosticsBase("acp-fresh-session-config-options"),
      phase: this.phase,
      timeoutMs: this.timeoutMs,
      variantProbe: { ...this.variantProbe },
      adapterProcess: this.agent.diagnostics?.() ?? { processID: this.agent.processID },
      technicalSessionPersisted: Boolean(this.sessionID),
      cleanupError: this.cleanupError,
      variantConfigIDs: this.variantConfigIDs
    }
  }
  close() {
    this.agent.off?.("exit", this.onAgentExit)
    return this.agent.close?.()
  }
}

export class HttpAgentModelCatalog extends CachedCatalog {
  constructor({ host, agentID, fetchImpl = fetch, timeoutMs = MODEL_CATALOG_TIMEOUT_MS, ttlMs = HTTP_MODEL_CATALOG_TTL_MS }) {
    super()
    this.host = host
    this.agentID = agentID
    this.fetchImpl = fetchImpl
    this.timeoutMs = timeoutMs
    this.ttlMs = ttlMs
    this.hiddenSessionIDs = new Set()
    this.source = "opencode-provider-runtime"
  }

  async #fetch(base, pathname, auth) {
    return this.fetchImpl(`${base}${pathname}`, {
      headers: { Accept: "application/json", ...(auth ? { Authorization: auth } : {}) }
    })
  }

  async #refresh() {
    this.lastAttemptAt = new Date().toISOString()
    await this.host.start?.()
    const host = this.host.readinessHost ?? this.host.host ?? "127.0.0.1"
    const base = `http://${httpHost(host)}:${this.host.port}`
    const auth = authorization(this.host.username, this.host.password)

    // `/config/providers` is configuration inventory and can retain entries that runtime resolution
    // later rejects. OpenCode's runtime provider inventory is the picker authority.
    for (const pathname of ["/provider", "/api/provider"]) {
      const response = await this.#fetch(base, pathname, auth)
      if (response.status === 404 || response.status === 405) continue
      if (!response.ok) throw new Error(`Refreshing ${this.agentID} models from ${pathname} failed with HTTP ${response.status}`)
      const models = modelsFromRuntimeProvidersResponse(await response.json())
      if (!models.length) throw new Error(`Agent ${this.agentID} did not advertise any connected runtime models`)
      this.source = `opencode-runtime:${pathname}`
      return this.remember(models)
    }

    // Compatibility only for OpenCode versions from before the runtime provider route.
    const response = await this.#fetch(base, "/config/providers", auth)
    if (!response.ok) throw new Error(`Refreshing ${this.agentID} models failed with HTTP ${response.status}`)
    const models = modelsFromProvidersResponse(await response.json())
    if (!models.length) throw new Error(`Agent ${this.agentID} did not advertise any models`)
    this.source = "opencode-config-providers-legacy"
    return this.remember(models)
  }

  #fresh() {
    const refreshed = Date.parse(this.refreshedAt ?? "")
    return this.cache.length > 0 && Number.isFinite(refreshed) && Date.now() - refreshed < this.ttlMs
  }

  async list({ allowStale = true, refresh = false } = {}) {
    if (!refresh && this.#fresh()) return this.result(this.cache, false)
    if (!this.inFlight) {
      const operation = withTimeout(this.#refresh(), this.timeoutMs, `${this.agentID} model catalog`)
      let wrapped
      wrapped = operation.finally(() => {
        if (this.inFlight === wrapped) this.inFlight = null
      })
      this.inFlight = wrapped
    }
    try {
      return await this.inFlight
    } catch (error) {
      if (allowStale) return this.stale(error)
      this.lastError = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  async resolve(model) { return this.resolveResult(await this.list({ allowStale: false }), model) }
  async validate(model) { await this.resolve(model) }
  diagnostics() {
    return {
      ...this.diagnosticsBase(this.source),
      timeoutMs: this.timeoutMs,
      ttlMs: this.ttlMs,
      hostProcessID: this.host.processID
    }
  }
  close() {}
}

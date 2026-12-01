function choices(schema) {
  const raw = schema?.oneOf ?? schema?.anyOf ?? schema?.enum ?? []
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (typeof entry === "string") return [{ label: entry, value: entry, description: "" }]
    if (typeof entry?.const !== "string") return []
    return [{ label: entry.title ?? entry.const, value: entry.const, description: entry.description ?? "" }]
  })
}

/** Keep the legacy card contract alongside OMP's richer form presentation. */
export function parseAcpQuestion(params, html) {
  const { properties, required } = params?.requestedSchema ?? {}
  if (params?.mode !== "form" || typeof params.sessionId !== "string" || !params.sessionId
    || !properties || typeof properties !== "object" || Array.isArray(properties)) return undefined
  const fields = []
  for (const [key, field] of Object.entries(properties)) {
    if (!field || typeof field !== "object" || ["__proto__", "constructor", "prototype"].includes(key)) return undefined
    if (key.endsWith("__other") && Object.hasOwn(properties, key.slice(0, -7))) continue
    if (!["string", "boolean", "number", "integer", "array"].includes(field.type)) return undefined
    const multiple = field.type === "array"
    const options = field.type === "boolean"
      ? [{ label: "Yes", value: true, description: "" }, { label: "No", value: false, description: "" }]
      : choices(multiple ? field.items : field)
    if (multiple && !options.length) return undefined
    const other = properties[`${key}__other`]?.type === "string" ? `${key}__other` : undefined
    fields.push({
      key, other, type: field.type, options, multiple, custom: Boolean(other || !options.length),
      header: typeof field.description === "string" ? field.description : "",
      question: field.title || key,
      required: Array.isArray(required) && required.includes(key),
      default: field.default,
      format: field.format,
      otherDescription: other ? properties[other].description : undefined
    })
  }
  if (!fields.length) return undefined
  return {
    fields,
    form: {
      fields,
      message: typeof params.message === "string" ? params.message : "",
      html: typeof html === "string" ? html : undefined,
      _meta: params._meta
    },
    questions: fields.map(({ question, header, options, multiple, custom }) => ({ question, header, multiple, custom,
      options: options.map(({ label, description }) => ({ label, description })) }))
  }
}

export function answerAcpQuestion(fields, answers) {
  if (!Array.isArray(answers) || answers.length > fields.length) throw new Error("Invalid question answers")
  const content = Object.create(null)
  fields.forEach(({ key, other, type, options, multiple, custom }, index) => {
    const answerForField = answers[index]
    if (answerForField === undefined) return
    const selected = []
    const typed = []
    if (Array.isArray(answerForField)) {
      // Old renderers post option labels and custom text in the same array.
      for (const answer of answerForField) {
        if (typeof answer !== "string" || !answer.trim()) throw new Error("Invalid question answer")
        const option = options.find(({ label }) => label === answer)
        if (option) selected.push(option.value)
        else typed.push(answer)
      }
    } else {
      const { values, other: freeText } = answerForField ?? {}
      if (!Array.isArray(values) || (freeText !== undefined && (!other || typeof freeText !== "string" || !freeText.trim()))) {
        throw new Error("Invalid question answer")
      }
      for (const value of values) {
        if (options.some((option) => option.value === value)) selected.push(value)
        else if (!options.length && typeof value === "string" && value.trim()) typed.push(value)
        else throw new Error("Invalid question answer")
      }
      if (freeText !== undefined) {
        if (!multiple && selected.length) throw new Error("Choose an option or enter an Other answer")
        typed.push(freeText)
      }
    }
    if ((!multiple && selected.length > 1) || typed.length > 1 || (!custom && typed.length)) throw new Error("Invalid question answer")
    if (selected.length) content[key] = multiple ? selected : selected[0]
    if (!typed.length) return
    if (other) content[other] = typed[0]
    else if (type === "string") content[key] = typed[0]
    else {
      const value = Number(typed[0])
      if (!Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) throw new Error("A valid number is required")
      content[key] = value
    }
  })
  return { action: "accept", content }
}

import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { debuglog, promisify } from "node:util"
import { withoutGatewayCredentials } from "./child-environment.js"

const debug = debuglog("hr-omp-mcp")
const exec = promisify(execFile)
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const safeName = (name) => /^[\w.@/-]{1,128}$/.test(name) && !["__proto__", "constructor", "prototype"].includes(name)

async function readConfig(file) {
  try {
    const config = JSON.parse(await readFile(file, "utf8"))
    return isObject(config) ? config : undefined
  } catch (error) {
    if (error?.code !== "ENOENT") debug("Ignoring unreadable MCP config")
    return undefined
  }
}

/** OMP loads `<agent dir>/.env` into its own environment; `${VAR}` placeholders in mcp.json resolve from it. */
async function readDotEnv(file) {
  let text
  try {
    text = await readFile(file, "utf8")
  } catch (error) {
    if (error?.code !== "ENOENT") debug("Ignoring unreadable OMP .env")
    return {}
  }
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!match || !safeName(match[1])) continue
    let value = match[2]
    const quote = value[0]
    if ((quote === "\"" || quote === "'") && value.length > 1 && value.endsWith(quote)) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, "")
    values[match[1]] = value
  }
  return values
}

async function projectMcpEnabled(cwd, env) {
  try {
    const { stdout } = await exec("omp", ["config", "get", "mcp.enableProjectConfig", "--json"], {
      cwd, env, timeout: 3000, maxBuffer: 8192, windowsHide: true
    })
    const result = JSON.parse(stdout)
    return result?.key === "mcp.enableProjectConfig" && result.value === true
  } catch {
    return false
  }
}

function expand(value, env) {
  return value.replace(/\$\{([^}:]+)(?::-([^}]*))?\}/g, (match, key, fallback) => {
    const entry = Object.hasOwn(env, key) ? env[key] : undefined
    return entry !== undefined && (fallback === undefined || entry !== "") ? entry : fallback ?? match
  })
}

function mapping(name, server, env) {
  if (!isObject(server)) return "invalid server definition"
  const type = server.type ?? (server.command ? "stdio" : "http")
  const common = ["type", "enabled"]
  const pairs = (record) => Object.entries(record ?? {}).map(([name, value]) => ({ name, value: expand(value, env) }))
  const validPairs = (record) => record === undefined
    || (isObject(record) && Object.entries(record).every(([key, value]) => safeName(key) && typeof value === "string"))
  if (type === "stdio") {
    if (Object.keys(server).some((key) => ![...common, "command", "args", "env"].includes(key))) return "unsupported stdio fields"
    if (typeof server.command !== "string" || !server.command || !validPairs(server.env)
      || (server.args !== undefined && (!Array.isArray(server.args) || !server.args.every((value) => typeof value === "string")))) {
      return "invalid stdio fields"
    }
    return { name, command: expand(server.command, env), args: (server.args ?? []).map((value) => expand(value, env)), env: pairs(server.env) }
  }
  if (type === "http" || type === "sse") {
    if (Object.keys(server).some((key) => ![...common, "url", "headers"].includes(key))) return "unsupported remote fields"
    if (typeof server.url !== "string" || !server.url || !validPairs(server.headers)) return "invalid remote fields"
    return { type, name, url: expand(server.url, env), headers: pairs(server.headers) }
  }
  return "unsupported transport"
}

/** ACP cannot represent every native definition. Never downgrade one silently or run !commands here. */
export async function loadOmpAcpMcpServers(cwd, {
  env = withoutGatewayCredentials(process.env),
  agentDirectory = env.PI_CODING_AGENT_DIR || path.join(homedir(), ".omp", "agent"),
  allowProject = projectMcpEnabled
} = {}) {
  const user = (await readConfig(path.join(agentDirectory, "mcp.json"))) ?? {}
  // The process environment wins over the file, as it does for OMP itself.
  const expansionEnv = { ...(await readDotEnv(path.join(agentDirectory, ".env"))), ...env }
  const disabled = new Set(Array.isArray(user.disabledServers) ? user.disabledServers : [])
  const enabled = new Set(Array.isArray(user.enabledServers) ? user.enabledServers : [])
  const candidate = await readConfig(path.join(cwd, ".omp", "mcp.json"))
  const project = candidate && await allowProject(cwd, env) ? candidate : undefined
  if (candidate && !project) debug("Ignoring project MCP config because native discovery was not confirmed")
  const servers = {
    ...(isObject(user.mcpServers) ? user.mcpServers : {}),
    ...(isObject(project?.mcpServers) ? project.mcpServers : {})
  }
  return Object.entries(servers).flatMap(([name, server]) => {
    if (!safeName(name) || disabled.has(name) || (server?.enabled === false && !enabled.has(name))) return []
    const result = mapping(name, server, expansionEnv)
    if (typeof result !== "string") return [result]
    debug("Skipping MCP server %s: %s", name, result)
    return []
  })
}

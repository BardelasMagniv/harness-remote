import { request } from "node:http"

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
const devicePattern = new RegExp(`^(?:android|desktop)-${uuid}$`)
const ackPattern = new RegExp(`^/v1/owner-alerts/(${uuid}|gateway-watchdog-[0-9a-f]{32})/ack$`)

/** Only these fixed routes are forwarded after the daemon has authenticated its owner. */
export function ownerAlertRequest(method, url, socketPath) {
  const id = method === "POST" ? ackPattern.exec(url.pathname)?.[1] : undefined
  if (!socketPath || (!id && !(method === "GET" && url.pathname === "/v1/owner-alerts"))) return null
  const device = url.searchParams.getAll("device")
  if (device.length !== 1 || !devicePattern.test(device[0]) || [...url.searchParams].length !== 1) {
    return Promise.resolve({ status: 400, body: "" })
  }
  const path = `${id ? `/alerts/${id}/ack` : "/alerts"}?device=${device[0]}`
  return new Promise((resolve) => {
    const unavailable = () => resolve({ status: 503, body: "" })
    const upstream = request({ socketPath, path, method, agent: false }, (response) => {
      if (response.statusCode !== 200) {
        response.resume()
        resolve({ status: [204, 404, 503].includes(response.statusCode) ? response.statusCode : 503, body: "" })
        return
      }
      response.setEncoding("utf8")
      let body = ""
      response.on("data", (chunk) => {
        body += chunk
        if (body.length > 96 * 1024) { unavailable(); upstream.destroy() }
      })
      response.on("end", () => resolve({ status: 200, body }))
      response.on("error", unavailable)
    })
    upstream.setTimeout(3000, () => upstream.destroy())
    upstream.on("error", unavailable)
    upstream.end()
  })
}

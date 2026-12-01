import { requestVoiceMicrophone, VOICE_ORIGIN } from "./voice-device"
import { liveContextText, wireRecord } from "./voice-live-protocol"

const broker = `${VOICE_ORIGIN}/v1/live`
const events = ["delegation.created", "input_transcript.added", "output_transcript.added", "turn.done", "session.started", "session.updated", "error", "ended"]

type LiveTransportOptions = {
  audio: HTMLAudioElement
  signal: AbortSignal
  onEvent: (event: Record<string, unknown>) => void
  onDisconnect: (message: string) => void
}

export type LiveTransport = {
  mute: (muted: boolean) => void
  context: (delegationId: string, text: string) => Promise<void>
  output: () => MediaStream | null
  input: MediaStream
}

async function post(path: string, body?: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const deadline = AbortSignal.timeout(30_000)
  const response = await fetch(`${broker}/${path}`, {
    method: "POST", credentials: "omit", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline, keepalive: path.endsWith("/close")
  })
  const payload = wireRecord(await response.json().catch(() => null))
  if (!response.ok || !payload) {
    const message = payload?.message
    throw new Error(typeof message === "string" ? message : "Live voice is unavailable. You can still use the chat.")
  }
  return payload
}

export async function connectLive({ audio, signal, onEvent, onDisconnect }: LiveTransportOptions): Promise<LiveTransport> {
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") throw new Error("Live voice is not available on this device.")
  await requestVoiceMicrophone()
  signal.throwIfAborted()
  const input = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
  if (signal.aborted) { input.getTracks().forEach((track) => track.stop()); signal.throwIfAborted() }
  let peer: RTCPeerConnection | undefined
  let eventStream: EventSource | undefined
  let output: MediaStream | null = null
  let callId = ""
  let closed = false
  function close() {
    if (closed) return
    closed = true
    eventStream?.close()
    peer?.close()
    input.getTracks().forEach((track) => track.stop())
    audio.pause()
    audio.srcObject = null
    signal.removeEventListener("abort", close)
    if (callId) void post(`${callId}/close`).catch(() => undefined)
  }
  signal.addEventListener("abort", close, { once: true })
  const fail = (text: string) => { if (!closed) { close(); onDisconnect(text) } }
  try {
    const rtc = new RTCPeerConnection()
    peer = rtc
    const channel = rtc.createDataChannel("oai-events")
    channel.onmessage = () => { /* Authoritative events come from the broker sideband. */ }
    for (const track of input.getAudioTracks()) rtc.addTrack(track, input)
    rtc.ontrack = (event) => {
      if (closed) return
      output = event.streams[0] ?? new MediaStream([event.track])
      audio.srcObject = output
      void audio.play().catch(() => fail("The device blocked call audio. Close Live and try again."))
    }
    rtc.onconnectionstatechange = () => {
      if (rtc.connectionState === "failed" || rtc.connectionState === "closed") fail("The voice connection ended. Reopen Live to try again.")
    }
    await rtc.setLocalDescription(await rtc.createOffer())
    const offer = rtc.localDescription?.sdp
    if (!offer) throw new Error("The device could not make a voice connection.")
    const answer = await post("session", { sdp: offer }, signal)
    if (typeof answer.callId !== "string" || !/^[\w-]{1,256}$/.test(answer.callId) || typeof answer.sdp !== "string") {
      throw new Error("The Live server returned an invalid connection.")
    }
    callId = answer.callId
    if (signal.aborted) { void post(`${callId}/close`).catch(() => undefined); signal.throwIfAborted() }
    await rtc.setRemoteDescription({ type: "answer", sdp: answer.sdp })
    signal.throwIfAborted()
    const source = new EventSource(`${broker}/${callId}/events`)
    eventStream = source
    for (const type of events) source.addEventListener(type, (event) => {
      if (closed || signal.aborted) return
      if (!(event instanceof MessageEvent)) { fail("The Live service disconnected. Reopen Live to try again."); return }
      try {
        const value = wireRecord(JSON.parse(event.data))
        if (value?.type === type) onEvent(value)
      } catch { fail("The Live service sent an unreadable event.") }
    })
    return {
      input,
      output: () => output,
      mute: (muted) => input.getAudioTracks().forEach((track) => { track.enabled = !muted }),
      context: async (delegationId, text) => { await post(`${callId}/context`, { delegationId, text: liveContextText(text) }, signal) }
    }
  } catch (error) { close(); throw error }
}

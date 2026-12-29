import WebSocket from "ws"
import type { SttEngineOptions } from "../../../../types/ai/AiSettings"
import { buildPlainKeyterms } from "../../../../frontend/ai/scripture/churchLexicon"
import { getAiKey } from "../../setup/aiKeys"
import { isMusicAnnotation, type DriverCallbacks, type TranscriptionDriver } from "../sttHelper"

const AAI_ENDPOINTS: Record<string, string> = {
    global: "wss://streaming.assemblyai.com/v3/ws",
    us: "wss://streaming.us.assemblyai.com/v3/ws",
    eu: "wss://streaming.eu.assemblyai.com/v3/ws"
}

export class AssemblyAiTranscriber implements TranscriptionDriver {
    private ws: WebSocket | null = null
    private pcmAccum: Buffer[] = []
    private accumBytes = 0
    private stopped = false
    private paused = false
    private ready = false
    private lastVad: "listening" | "speaking" | "processing" = "listening"
    private readonly lang: string
    private readonly worshipGate: boolean

    constructor(
        private options: SttEngineOptions,
        private onSegment: DriverCallbacks["onSegment"],
        private onError: DriverCallbacks["onError"],
        private onInterim?: DriverCallbacks["onInterim"],
        private onVadState?: DriverCallbacks["onVadState"],
        private onScene?: DriverCallbacks["onScene"]
    ) {
        this.lang = (options.language || "en").trim() || "en"
        this.worshipGate = options.worshipGate !== false
    }

    async start(): Promise<void> {
        const apiKey = getAiKey("assemblyai")
        if (!apiKey) {
            throw new Error("AssemblyAI API key is missing. Add it in Settings → Smart.")
        }

        const region = this.options.assemblyRegion || "global"
        const base = AAI_ENDPOINTS[region] || AAI_ENDPOINTS.global
        const keyterms = buildPlainKeyterms(this.options, 98)

        const params = new URLSearchParams({
            sample_rate: "16000",
            speech_model: "assemblyai-stt-3-7-realtime",
            include_partial_turns: "true",
            mode: "balanced",
            prompt: "Live Christian sermon preaching, Bible scripture reading, expository teaching, prayer, and theology."
        })
        if (this.lang !== "auto") {
            params.set("language_codes", JSON.stringify([this.lang]))
        }
        if (keyterms.length > 0) {
            params.set("keyterms_prompt", JSON.stringify(keyterms))
        }

        const url = `${base}?${params.toString()}`

        await new Promise<void>((resolve, reject) => {
            let settled = false
            const ws = new WebSocket(url, {
                // CRITICAL: AssemblyAI v3 requires raw API key with NO "Bearer " prefix
                headers: { Authorization: apiKey.trim() }
            })
            this.ws = ws

            const timeout = setTimeout(() => {
                if (settled) return
                settled = true
                try {
                    ws.terminate()
                } catch {}
                reject(new Error("AssemblyAI WebSocket connection timed out"))
            }, 10000)

            ws.on("message", (raw) => {
                let msg: any
                try {
                    msg = JSON.parse(raw.toString())
                } catch {
                    return
                }

                if (msg?.type === "Begin") {
                    clearTimeout(timeout)
                    this.ready = true
                    if (!settled) {
                        settled = true
                        this.onScene?.("speech")
                        this.emitVad("listening")
                        resolve()
                    }
                    return
                }

                if (msg?.type === "Error") {
                    const detail = msg?.error || msg?.detail || "AssemblyAI streaming error"
                    if (!settled) {
                        clearTimeout(timeout)
                        settled = true
                        reject(new Error(detail))
                    } else if (!this.stopped) {
                        this.onError(`AssemblyAI error: ${detail}`)
                    }
                    return
                }

                if (this.stopped || this.paused) return

                if (msg?.type === "SpeechStarted") {
                    this.emitVad("speaking")
                    return
                }

                if (msg?.type === "Turn") {
                    const text = String(msg?.transcript || "").trim()
                    const isEnd = Boolean(msg?.end_of_turn)
                    if (!text) {
                        if (isEnd) this.emitVad("listening")
                        return
                    }
                    if (this.worshipGate && isMusicAnnotation(text)) {
                        this.onScene?.("worship")
                        this.onInterim?.("")
                        this.emitVad("listening")
                        return
                    }
                    if (!isEnd) {
                        this.emitVad("speaking")
                        this.onInterim?.(text)
                        return
                    }
                    const words = Array.isArray(msg?.words) ? msg.words : []
                    const startMs = Number(words[0]?.start || 0)
                    const endMs = Number(words[words.length - 1]?.end || startMs)
                    const avgConf = words.length
                        ? Math.round((words.reduce((acc: number, w: any) => acc + (Number(w.confidence) || 0.9), 0) / words.length) * 100)
                        : undefined

                    this.onSegment({
                        text,
                        startMs,
                        endMs,
                        language: this.lang === "auto" ? undefined : this.lang,
                        utteranceEnd: true,
                        confidence: avgConf
                    })
                    this.onInterim?.("")
                    this.emitVad("listening")
                }
            })

            ws.on("error", (err) => {
                clearTimeout(timeout)
                const msg = String((err as Error)?.message || err)
                if (!settled) {
                    settled = true
                    reject(new Error(msg))
                } else if (!this.stopped) {
                    this.onError(`AssemblyAI stream error: ${msg}`)
                }
            })

            ws.on("close", (code, reason) => {
                clearTimeout(timeout)
                if (!settled) {
                    settled = true
                    reject(new Error(`AssemblyAI closed (${code}${reason?.length ? `: ${reason.toString()}` : ""})`))
                } else if (!this.stopped && code !== 1000 && code !== 1005) {
                    this.onError(`AssemblyAI stream closed (${code})`)
                }
            })
        })
    }

    pause() {
        this.paused = true
        this.pcmAccum = []
        this.accumBytes = 0
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: "ForceEndpoint" }))
        }
        this.emitVad("listening")
    }

    resume() {
        this.paused = false
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !this.ready || !buffer?.byteLength || !this.ws) return
        if (this.ws.readyState !== WebSocket.OPEN) return

        // Batch 40ms worklet slices into 80ms binary chunks (2560 bytes, within 50-100ms recommendation)
        this.pcmAccum.push(Buffer.from(buffer))
        this.accumBytes += buffer.byteLength
        if (this.accumBytes >= 2560) {
            const payload = Buffer.concat(this.pcmAccum, this.accumBytes)
            this.pcmAccum = []
            this.accumBytes = 0
            this.ws.send(payload)
        }
    }

    async stop(): Promise<void> {
        this.stopped = true
        this.ready = false
        this.pcmAccum = []
        this.accumBytes = 0
        const ws = this.ws
        this.ws = null
        if (!ws) return
        try {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "Terminate" }))
            }
            ws.close(1000)
        } catch {}
    }

    private emitVad(next: "listening" | "speaking" | "processing") {
        if (this.lastVad !== next) {
            this.lastVad = next
            this.onVadState?.(next)
        }
    }
}


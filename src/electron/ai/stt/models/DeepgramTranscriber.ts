import WebSocket from "ws"
import type { SttEngineOptions } from "../../../../types/ai/AiSettings"
import { buildPlainKeyterms } from "../../../../frontend/ai/scripture/churchLexicon"
import { getAiKey } from "../../setup/aiKeys"
import { isMusicAnnotation, type DriverCallbacks, type TranscriptionDriver } from "../sttHelper"

const MAX_PENDING_BYTES = 16000 * 2 * 2 // 2 s cap while WebSocket handshakes

export class DeepgramTranscriber implements TranscriptionDriver {
    private ws: WebSocket | null = null
    private pending: Uint8Array[] = []
    private pendingBytes = 0
    private keepAliveTimer: NodeJS.Timeout | null = null
    private stopped = false
    private paused = false
    private lastVad: "listening" | "speaking" | "processing" = "listening"
    private readonly worshipGate: boolean
    private readonly lang: string

    constructor(
        private options: SttEngineOptions,
        private onSegment: DriverCallbacks["onSegment"],
        private onError: DriverCallbacks["onError"],
        private onInterim?: DriverCallbacks["onInterim"],
        private onVadState?: DriverCallbacks["onVadState"],
        private onScene?: DriverCallbacks["onScene"]
    ) {
        this.worshipGate = options.worshipGate !== false
        this.lang = (options.language || "en").trim() || "en"
    }

    async start(): Promise<void> {
        const apiKey = getAiKey("deepgram")
        if (!apiKey) {
            throw new Error("Deepgram API key is missing. Add it in Settings → Smart.")
        }

        const params = new URLSearchParams({
            model: "nova-3",
            encoding: "linear16",
            sample_rate: "16000",
            channels: "1",
            interim_results: "true",
            smart_format: "true",
            punctuate: "true",
            numerals: "true",
            vad_events: "true",
            endpointing: "350",
            utterance_end_ms: "1000",
            language: this.lang === "auto" ? "multi" : this.lang
        })

        // CRITICAL: Never send language_hint unless language === "multi" (HTTP 400 otherwise)
        if (this.lang === "auto") {
            params.append("language_hint", "en")
        }

        const keyterms = buildPlainKeyterms(this.options, 50)
        for (const term of keyterms) {
            params.append("keyterm", term)
        }

        const url = `wss://api.deepgram.com/v1/listen?${params.toString()}`

        await new Promise<void>((resolve, reject) => {
            let settled = false
            const ws = new WebSocket(url, {
                headers: { Authorization: `Token ${apiKey}` }
            })
            this.ws = ws

            const timeout = setTimeout(() => {
                if (settled) return
                settled = true
                try {
                    ws.terminate()
                } catch {}
                reject(new Error("Deepgram WebSocket connection timed out"))
            }, 10000)

            ws.once("open", () => {
                clearTimeout(timeout)
                if (this.stopped) {
                    ws.close()
                    return
                }
                settled = true
                this.onScene?.("speech")
                this.emitVad("listening")
                if (keyterms.length > 0) {
                    ws.send(JSON.stringify({ type: "Configure", keyterms: keyterms.slice(0, 50) }))
                }

                // Flush any early audio packets captured during handshake
                while (this.pending.length && ws.readyState === WebSocket.OPEN) {
                    const chunk = this.pending.shift()!
                    this.pendingBytes -= chunk.byteLength
                    ws.send(chunk)
                }

                this.keepAliveTimer = setInterval(() => {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ type: "KeepAlive" }))
                    }
                }, 8000)

                resolve()
            })

            ws.on("message", (raw) => this.handleMessage(raw.toString()))

            ws.on("error", (err) => {
                clearTimeout(timeout)
                const msg = String((err as Error)?.message || err)
                if (!settled) {
                    settled = true
                    reject(new Error(msg))
                } else if (!this.stopped) {
                    this.onError(`Deepgram stream error: ${msg}`)
                }
            })

            ws.on("close", (code, reason) => {
                clearTimeout(timeout)
                if (this.keepAliveTimer) {
                    clearInterval(this.keepAliveTimer)
                    this.keepAliveTimer = null
                }
                if (!settled) {
                    settled = true
                    reject(new Error(`Deepgram connection closed (${code}${reason?.length ? `: ${reason.toString()}` : ""})`))
                } else if (!this.stopped && code !== 1000 && code !== 1005) {
                    this.onError(`Deepgram stream closed (${code})`)
                }
            })
        })
    }

    pause() {
        this.paused = true
        this.pending = []
        this.pendingBytes = 0
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: "Finalize" }))
        }
        this.emitVad("listening")
    }

    resume() {
        this.paused = false
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !buffer?.byteLength || !this.ws) return

        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(buffer)
            return
        }

        if (this.ws.readyState === WebSocket.CONNECTING) {
            const copy = new Uint8Array(buffer)
            this.pending.push(copy)
            this.pendingBytes += copy.byteLength
            while (this.pendingBytes > MAX_PENDING_BYTES && this.pending.length) {
                const dropped = this.pending.shift()!
                this.pendingBytes -= dropped.byteLength
            }
        }
    }

    async stop(): Promise<void> {
        this.stopped = true
        if (this.keepAliveTimer) {
            clearInterval(this.keepAliveTimer)
            this.keepAliveTimer = null
        }
        this.pending = []
        this.pendingBytes = 0

        const ws = this.ws
        this.ws = null
        if (!ws) return

        try {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "CloseStream" }))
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

    private handleMessage(raw: string) {
        if (this.stopped) return

        let msg: any
        try {
            msg = JSON.parse(raw)
        } catch {
            return
        }

        if (msg?.type === "UtteranceEnd") {
            // Ignore phantom UtteranceEnd signals when last_word_end === -1
            if (msg.last_word_end === -1) return
            this.emitVad("listening")
            this.onInterim?.("")
            return
        }

        if (msg?.type !== "Results") return

        const alt = msg.channel?.alternatives?.[0]
        const text = String(alt?.transcript || "").trim()
        const isFinal = Boolean(msg.is_final)
        const speechFinal = Boolean(msg.speech_final)
        const startMs = Math.round((Number(msg.start) || 0) * 1000)
        const endMs = Math.round(((Number(msg.start) || 0) + (Number(msg.duration) || 0)) * 1000)
        const confidence = typeof alt?.confidence === "number" ? Math.round(alt.confidence * 100) : undefined

        if (!text) {
            if (speechFinal) this.emitVad("listening")
            return
        }

        const music = this.worshipGate && isMusicAnnotation(text)
        if (music) {
            this.onScene?.("worship")
            this.emitVad("listening")
            this.onInterim?.("")
            return
        }

        this.onScene?.("speech")

        if (!isFinal) {
            this.emitVad("speaking")
            this.onInterim?.(text)
            return
        }

        this.onSegment({
            text,
            startMs,
            endMs,
            language: this.lang === "auto" ? undefined : this.lang,
            utteranceEnd: speechFinal,
            confidence
        })

        if (speechFinal) {
            this.onInterim?.("")
            this.emitVad("listening")
        }
    }
}

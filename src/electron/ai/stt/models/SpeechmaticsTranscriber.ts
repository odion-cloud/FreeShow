import WebSocket from "ws"
import type { SttEngineOptions } from "../../../../types/ai/AiSettings"
import { buildSpeechmaticsVocab } from "../../../../frontend/ai/scripture/churchLexicon"
import { getAiKey } from "../../setup/aiKeys"
import { isMusicAnnotation, type DriverCallbacks, type TranscriptionDriver } from "../sttHelper"

const REGION_HOSTS: Record<string, string> = {
    global: "wss://global.rt.speechmatics.com/v2/",
    eu: "wss://eu.rt.speechmatics.com/v2",
    us: "wss://us.rt.speechmatics.com/v2",
    au: "wss://au.rt.speechmatics.com/v2"
}

export class SpeechmaticsTranscriber implements TranscriptionDriver {
    private ws: WebSocket | null = null
    private pingTimer: NodeJS.Timeout | null = null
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
        const apiKey = getAiKey("speechmatics")
        if (!apiKey) {
            throw new Error("Speechmatics API key is missing. Add it in Settings → Smart.")
        }

        const region = this.options.speechmaticsRegion || "global"
        const url = REGION_HOSTS[region] || REGION_HOSTS.global
        const vocab = buildSpeechmaticsVocab(this.options)

        await new Promise<void>((resolve, reject) => {
            let settled = false
            const ws = new WebSocket(url, {
                headers: { Authorization: `Bearer ${apiKey}` }
            })
            this.ws = ws

            const timeout = setTimeout(() => {
                if (settled) return
                settled = true
                try {
                    ws.terminate()
                } catch {}
                reject(new Error("Speechmatics WebSocket handshake timed out"))
            }, 12000)

            ws.once("open", () => {
                if (this.stopped) {
                    ws.close()
                    return
                }
                const startMsg = {
                    message: "StartRecognition",
                    audio_format: {
                        type: "raw",
                        encoding: "pcm_s16le",
                        sample_rate: 16000
                    },
                    transcription_config: {
                        language: this.lang === "auto" ? "multi" : this.lang,
                        model: this.lang === "auto" ? "melia-1" : "enhanced",
                        ...(this.lang === "auto" ? { language_hints: ["en"] } : {}),
                        max_delay: 1.0,
                        max_delay_mode: "flexible",
                        enable_partials: true,
                        additional_vocab: vocab
                    }
                }
                ws.send(JSON.stringify(startMsg))

                // Speechmatics closes if >3min pass without audio OR WebSocket ping/pong
                this.pingTimer = setInterval(() => {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.ping()
                    }
                }, 45000)
            })

            ws.on("message", (raw) => {
                let msg: any
                try {
                    msg = JSON.parse(raw.toString())
                } catch {
                    return
                }

                if (msg?.message === "RecognitionStarted") {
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

                if (msg?.message === "Error") {
                    const detail = msg?.reason || msg?.type || "Speechmatics recognition error"
                    if (!settled) {
                        clearTimeout(timeout)
                        settled = true
                        reject(new Error(detail))
                    } else if (!this.stopped) {
                        this.onError(`Speechmatics error: ${detail}`)
                    }
                    return
                }

                if (this.stopped || this.paused) return

                if (msg?.message === "AddPartialTranscript") {
                    const text = String(msg?.metadata?.transcript || "").trim()
                    if (!text) return
                    if (this.worshipGate && isMusicAnnotation(text)) return
                    this.emitVad("speaking")
                    this.onInterim?.(text)
                    return
                }

                if (msg?.message === "AddTranscript") {
                    const text = String(msg?.metadata?.transcript || "").trim()
                    if (!text) {
                        this.emitVad("listening")
                        return
                    }
                    if (this.worshipGate && isMusicAnnotation(text)) {
                        this.onScene?.("worship")
                        this.onInterim?.("")
                        this.emitVad("listening")
                        return
                    }
                    const startSec = Number(msg?.metadata?.start_time || 0)
                    const endSec = Number(msg?.metadata?.end_time || startSec)
                    this.onSegment({
                        text,
                        startMs: Math.round(startSec * 1000),
                        endMs: Math.round(endSec * 1000),
                        language: this.lang === "auto" ? undefined : this.lang,
                        utteranceEnd: true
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
                    this.onError(`Speechmatics stream error: ${msg}`)
                }
            })

            ws.on("close", (code, reason) => {
                clearTimeout(timeout)
                if (this.pingTimer) {
                    clearInterval(this.pingTimer)
                    this.pingTimer = null
                }
                if (!settled) {
                    settled = true
                    reject(new Error(`Speechmatics closed (${code}${reason?.length ? `: ${reason.toString()}` : ""})`))
                } else if (!this.stopped && code !== 1000 && code !== 1005) {
                    this.onError(`Speechmatics stream closed (${code})`)
                }
            })
        })
    }

    pause() {
        this.paused = true
        this.emitVad("listening")
    }

    resume() {
        this.paused = false
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !this.ready || !buffer?.byteLength || !this.ws) return
        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(buffer)
        }
    }

    async stop(): Promise<void> {
        this.stopped = true
        this.ready = false
        if (this.pingTimer) {
            clearInterval(this.pingTimer)
            this.pingTimer = null
        }
        const ws = this.ws
        this.ws = null
        if (!ws) return
        try {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ message: "EndOfStream", last_seq_no: 0 }))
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


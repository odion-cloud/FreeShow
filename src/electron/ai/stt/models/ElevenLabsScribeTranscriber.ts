import WebSocket from "ws"
import type { SttEngineOptions } from "../../../../types/ai/AiSettings"
import { buildElevenLabsKeytermLibrary } from "../../../../frontend/ai/scripture/churchLexicon"
import { getAiKey } from "../../setup/aiKeys"
import { isMusicAnnotation, type DriverCallbacks, type TranscriptionDriver } from "../sttHelper"

export class ElevenLabsScribeTranscriber implements TranscriptionDriver {
    private ws: WebSocket | null = null
    private sentFirstChunk = false
    private stopped = false
    private paused = false
    private connecting = false
    private lastAudioSentAt = 0
    private idleWatchTimer: NodeJS.Timeout | null = null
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
        const apiKey = getAiKey("elevenlabs")
        if (!apiKey) {
            throw new Error("ElevenLabs API key is missing. Add it in Settings → Smart.")
        }
        await this.connectSocket(apiKey)
    }

    private async connectSocket(apiKey: string): Promise<void> {
        if (this.stopped || this.connecting) return
        this.connecting = true
        this.sentFirstChunk = false

        const params = new URLSearchParams({
            model_id: "scribe_v3_live",
            audio_format: "pcm_16000",
            commit_strategy: "turn_prediction",
            vad_silence_threshold_secs: "1.5"
            // NOTE: Do NOT set filter_background_audio=true with include_timestamps=true (invalid_request crash)
        })
        if (this.lang !== "auto") {
            params.set("language_code", this.lang)
        }

        const url = `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params.toString()}`

        try {
            await new Promise<void>((resolve, reject) => {
                let settled = false
                const ws = new WebSocket(url, {
                    headers: { "xi-api-key": apiKey.trim() }
                })
                this.ws = ws

                const timeout = setTimeout(() => {
                    if (settled) return
                    settled = true
                    try {
                        ws.terminate()
                    } catch {}
                    reject(new Error("ElevenLabs Scribe Live connection timed out"))
                }, 10000)

                ws.on("message", (raw) => {
                    let msg: any
                    try {
                        msg = JSON.parse(raw.toString())
                    } catch {
                        return
                    }

                    const type = msg?.message_type || msg?.type
                    if (type === "session_started") {
                        clearTimeout(timeout)
                        if (!settled) {
                            settled = true
                            this.lastAudioSentAt = Date.now()
                            this.startIdleWatch()
                            this.onScene?.("speech")
                            this.emitVad("listening")
                            resolve()
                        }
                        return
                    }

                    if (type === "input_error" || type === "invalid_request" || type === "error") {
                        const detail = msg?.error || msg?.detail || type
                        if (!settled) {
                            clearTimeout(timeout)
                            settled = true
                            reject(new Error(detail))
                        } else if (!this.stopped) {
                            this.onError(`ElevenLabs error: ${detail}`)
                        }
                        return
                    }

                    if (this.stopped || this.paused) return

                    if (type === "partial_transcript") {
                        const text = String(msg?.text || "").trim()
                        if (!text || (this.worshipGate && isMusicAnnotation(text))) return
                        this.emitVad("speaking")
                        this.onInterim?.(text)
                        return
                    }

                    if (type === "committed_transcript" || type === "committed_transcript_with_timestamps") {
                        const text = String(msg?.text || "").trim()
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
                        this.onSegment({
                            text,
                            startMs: 0,
                            endMs: 0,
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
                        this.onError(`ElevenLabs stream error: ${msg}`)
                    }
                })

                ws.on("close", (code) => {
                    clearTimeout(timeout)
                    if (this.ws === ws) this.ws = null
                    if (!settled) {
                        settled = true
                        reject(new Error(`ElevenLabs closed (${code})`))
                    }
                })
            })
        } finally {
            this.connecting = false
        }
    }

    // ElevenLabs closes unconditionally after 15s with no messages. Sleep cleanly at 12s & reconnect lazily on speech.
    private startIdleWatch() {
        if (this.idleWatchTimer) clearInterval(this.idleWatchTimer)
        this.idleWatchTimer = setInterval(() => {
            if (this.stopped) return
            if (this.ws && Date.now() - this.lastAudioSentAt > 12000) {
                try {
                    this.ws.close(1000)
                } catch {}
                this.ws = null
            }
        }, 3000)
    }

    pause() {
        this.paused = true
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 }))
        }
        this.emitVad("listening")
    }

    resume() {
        this.paused = false
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !buffer?.byteLength) return
        if (!this.ws && !this.connecting) {
            const key = getAiKey("elevenlabs")
            if (key) void this.connectSocket(key).catch((err) => this.onError(String(err?.message || err)))
            return
        }
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return

        this.lastAudioSentAt = Date.now()
        const b64 = Buffer.from(buffer).toString("base64")
        const payload: any = {
            message_type: "input_audio_chunk",
            audio_base_64: b64,
            commit: false,
            sample_rate: 16000
        }
        if (!this.sentFirstChunk) {
            this.sentFirstChunk = true
            payload.keyterm_library = buildElevenLabsKeytermLibrary(this.options)
        }
        this.ws.send(JSON.stringify(payload))
    }

    async stop(): Promise<void> {
        this.stopped = true
        if (this.idleWatchTimer) {
            clearInterval(this.idleWatchTimer)
            this.idleWatchTimer = null
        }
        const ws = this.ws
        this.ws = null
        if (!ws) return
        try {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 }))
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


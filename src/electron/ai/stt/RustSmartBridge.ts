import http from "http"
import type { AudioHealthMetrics, SttEngineOptions } from "../../../types/ai/AiSettings"
import { SMART_MODULE_PORT, SmartModuleManager } from "../setup/SmartModuleManager"
import type { DriverCallbacks, RustScriptureEvent, SttScene, TranscriptionDriver } from "./sttHelper"

const COALESCE_BYTES = 1920 // ~60ms @ 16 kHz mono PCM16

function postJson(path: string, body?: Record<string, any>, timeoutMs = 35_000): Promise<{ status: number; data: any }> {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : ""
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: SMART_MODULE_PORT,
                path,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Content-Length": Buffer.byteLength(payload)
                },
                timeout: timeoutMs
            },
            (res) => {
                let raw = ""
                res.on("data", (chunk) => (raw += chunk))
                res.on("end", () => {
                    try {
                        resolve({ status: res.statusCode || 0, data: raw ? JSON.parse(raw) : {} })
                    } catch {
                        resolve({ status: res.statusCode || 0, data: { raw } })
                    }
                })
            }
        )
        req.on("timeout", () => req.destroy(new Error(`FreeShow Smart ${path} timed out`)))
        req.on("error", reject)
        if (payload) req.write(payload)
        req.end()
    })
}

/**
 * Thin Electron <-> Native Rust bridge for `freeshow-smart.exe`.
 * All STT inference, segmentation, Peel detokenization, hallucination filtering,
 * and TinyASR/Kirinki/Sherpa engine orchestration run natively inside Rust.
 */
export class RustSmartBridge implements TranscriptionDriver {
    private sseReq: http.ClientRequest | null = null
    private agent = new http.Agent({ keepAlive: true, maxSockets: 4 })
    private pendingChunks: Buffer[] = []
    private pendingBytes = 0
    private inFlightAudio = false
    private stopped = false
    private paused = false

    constructor(
        private options: SttEngineOptions,
        private onSegment: DriverCallbacks["onSegment"],
        private onError: DriverCallbacks["onError"],
        private onInterim?: DriverCallbacks["onInterim"],
        private onVadState?: DriverCallbacks["onVadState"],
        private onScene?: (scene: SttScene) => void,
        _onAudioHealth?: (health: AudioHealthMetrics) => void,
        private onScripture?: (ev: RustScriptureEvent) => void
    ) {}

    async start(): Promise<void> {
        this.stopped = false
        this.paused = false

        const started = await SmartModuleManager.start()
        if (!started.ok) {
            throw new Error(started.error || "FreeShow Smart module is not installed yet. Open the Smart tab to install it.")
        }

        this.openSse()

        const res = await postJson("/stt/start", {
            model: this.options.model || "peel-listen-1",
            language: this.options.language || "en",
            inputProfile: this.options.inputProfile || "room",
            strictEnglishGuard: this.options.strictEnglishGuard !== false
        })

        if (res.status >= 400 || res.data?.ok === false) {
            this.closeSse()
            throw new Error(res.data?.error || `Rust STT start failed (HTTP ${res.status})`)
        }
        this.onVadState?.("listening")
    }

    private openSse() {
        this.closeSse()
        const req = http.get(
            {
                hostname: "127.0.0.1",
                port: SMART_MODULE_PORT,
                path: "/events",
                headers: { Accept: "text/event-stream" }
            },
            (res) => {
                let buf = ""
                res.on("data", (chunk: Buffer) => {
                    if (this.stopped) return
                    buf += chunk.toString("utf8")
                    const frames = buf.split("\n\n")
                    buf = frames.pop() || ""
                    for (const frame of frames) {
                        for (const line of frame.split("\n")) {
                            if (!line.startsWith("data:")) continue
                            const raw = line.slice(5).trim()
                            if (!raw) continue
                            this.handleEvent(raw)
                        }
                    }
                })
                res.on("end", () => {
                    if (!this.stopped) {
                        setTimeout(() => {
                            if (!this.stopped) this.openSse()
                        }, 1000).unref?.()
                    }
                })
            }
        )
        req.on("error", () => {
            // Reconnect softly while daemon restarts
        })
        this.sseReq = req
    }

    private handleEvent(raw: string) {
        let ev: any
        try {
            ev = JSON.parse(raw)
        } catch {
            return
        }
        switch (ev.type) {
            case "transcript":
                if (ev.text) {
                    this.onSegment({
                        text: String(ev.text),
                        startMs: Number(ev.startMs || 0),
                        endMs: Number(ev.endMs || 0),
                        utteranceEnd: ev.utteranceEnd !== false,
                        lowRms: Boolean(ev.lowRms),
                        language: String(ev.language || this.options.language || "en")
                    })
                }
                break
            case "interim":
                this.onInterim?.(String(ev.text || ""), typeof ev.lockedPrefix === "string" ? ev.lockedPrefix : undefined)
                break
            case "vad":
                if (ev.vadState === "listening" || ev.vadState === "speaking" || ev.vadState === "processing") {
                    this.onVadState?.(ev.vadState)
                }
                break
            case "scene":
                if (ev.scene) this.onScene?.(ev.scene as SttScene)
                break
            case "scripture":
                if (ev.reference) {
                    this.onScripture?.({
                        reference: String(ev.reference),
                        book: ev.book ? String(ev.book) : undefined,
                        chapter: typeof ev.chapter === "number" ? ev.chapter : undefined,
                        verse: typeof ev.verse === "number" ? ev.verse : undefined,
                        endVerse: typeof ev.endVerse === "number" ? ev.endVerse : null,
                        kind: ev.kind ? String(ev.kind) : undefined,
                        confidence: Number(ev.confidence || 0),
                        autoPresent: Boolean(ev.autoPresent),
                        verseText: ev.verseText ? String(ev.verseText) : undefined
                    })
                }
                break
            case "error":
                if (ev.message) this.onError(String(ev.message))
                break
        }
    }

    private closeSse() {
        if (this.sseReq) {
            try {
                this.sseReq.destroy()
            } catch {}
            this.sseReq = null
        }
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !buffer?.byteLength) return
        this.pendingChunks.push(Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength))
        this.pendingBytes += buffer.byteLength
        if (this.pendingBytes >= COALESCE_BYTES && !this.inFlightAudio) {
            this.flushAudioHttp()
        }
    }

    private flushAudioHttp() {
        if (this.stopped || !this.pendingBytes || this.inFlightAudio) return
        // Only shed if backlog exceeds >4s, preserving the newest ~1.5s (24 chunks) so sentences stay intact (never 1-word bursts!)
        if (this.pendingBytes > 16_000 * 2 * 4) {
            this.pendingChunks = this.pendingChunks.slice(-24)
            this.pendingBytes = this.pendingChunks.reduce((a, b) => a + b.length, 0)
        }
        const payload = this.pendingChunks.length === 1 ? this.pendingChunks[0] : Buffer.concat(this.pendingChunks, this.pendingBytes)
        this.pendingChunks = []
        this.pendingBytes = 0
        this.inFlightAudio = true

        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: SMART_MODULE_PORT,
                path: "/stt/audio",
                method: "POST",
                agent: this.agent,
                headers: {
                    "Content-Type": "application/octet-stream",
                    "Content-Length": payload.byteLength
                },
                timeout: 4000
            },
            (res) => {
                res.resume()
                res.on("end", () => {
                    this.inFlightAudio = false
                    if (this.pendingBytes >= COALESCE_BYTES && !this.stopped && !this.paused) {
                        this.flushAudioHttp()
                    }
                })
            }
        )
        req.on("error", () => {
            this.inFlightAudio = false
        })
        req.on("timeout", () => {
            req.destroy()
            this.inFlightAudio = false
        })
        req.end(payload)
    }

    pause(): void {
        // Pause and Stop behave identically: stop SSE + flush all pending audio + stop Rust STT immediately
        void this.stop()
        this.onVadState?.("listening")
    }

    resume(): void {
        this.pendingChunks = []
        this.pendingBytes = 0
        this.paused = false
        void postJson("/stt/resume", undefined, 2500).catch(() => {})
    }

    flush(): void {
        if (this.stopped || this.paused) return
        if (this.pendingBytes > 0 && !this.inFlightAudio) this.flushAudioHttp()
        void postJson("/stt/flush", undefined, 2500).catch(() => {})
    }

    async stop(): Promise<void> {
        this.stopped = true
        this.paused = true
        this.pendingChunks = []
        this.pendingBytes = 0
        this.closeSse()
        this.agent.destroy()
        await postJson("/stt/stop", undefined, 2500).catch(() => {})
    }
}


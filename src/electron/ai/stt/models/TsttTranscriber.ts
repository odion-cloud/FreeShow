import path from "path"
import type { AudioHealthMetrics, SttEngineOptions } from "../../../../types/ai/AiSettings"
import { LocalModelManager } from "../../setup/LocalModelManager"
import { ensureTsttRuntime, isTsttRuntimeReady } from "../../setup/models/sttModels"
import type { DriverCallbacks, SttScene, TranscriberSegment, TranscriptionDriver } from "../sttHelper"
import { TsttDriver, type TsttWorkerRequest, type TsttWorkerResponse } from "./tsttWorker"

const WORKER_START_TIMEOUT = 30000
const WORKER_FLUSH_TIMEOUT = 500
const WORKER_STALL_TIMEOUT = 60000
const WORKER_STALL_CHECK_INTERVAL = 5000

export class TsttTranscriber implements TranscriptionDriver {
    private options: SttEngineOptions
    private onSegment: (segment: TranscriberSegment) => void
    private onError: (message: string) => void
    private onInterim?: (text: string) => void
    private onVadState?: (vadState: "listening" | "speaking" | "processing") => void
    private onScene?: (scene: SttScene) => void
    private onAudioHealth?: (health: AudioHealthMetrics) => void

    private child: Electron.UtilityProcess | null = null
    private fallback: TsttDriver | null = null
    private stopped = false
    private paused = false

    private readyResolve: ((ok: boolean) => void) | null = null
    private stoppedResolve: (() => void) | null = null
    private startErrorMessage = ""

    private lastWorkerMessageAt = 0
    private stallTimer: NodeJS.Timeout | null = null
    private restarting = false
    private modelDir = ""
    private tsttRuntimeDir = ""
    private loopbackSeq = 0
    private loopbackResolvers = new Map<number, (payload: any) => void>()

    constructor(
        options: SttEngineOptions,
        onSegment: (segment: TranscriberSegment) => void,
        onError: (message: string) => void,
        onInterim?: (text: string) => void,
        onVadState?: (vadState: "listening" | "speaking" | "processing") => void,
        onScene?: (scene: SttScene) => void,
        onAudioHealth?: DriverCallbacks["onAudioHealth"]
    ) {
        this.options = options
        this.onSegment = onSegment
        this.onError = onError
        this.onInterim = onInterim
        this.onVadState = onVadState
        this.onScene = onScene
        this.onAudioHealth = onAudioHealth
    }

    async start() {
        this.tsttRuntimeDir = LocalModelManager.getEngineDir("tstt")
        if (!isTsttRuntimeReady(this.tsttRuntimeDir)) {
            await ensureTsttRuntime(this.tsttRuntimeDir)
        }

        const preferredId = this.options.model || "cohere-nano-q4"
        const candidateIds = [preferredId, "cohere-nano-q4", "cohere-nano-q8", "tstt-accurate", "tstt-tiny"]
        for (const id of candidateIds) {
            const st = await LocalModelManager.getStatus(id)
            if (st.ready && st.localPath) {
                this.modelDir = st.localPath
                break
            }
        }
        if (!this.modelDir) {
            throw new Error(`Ear model (${preferredId}) is not downloaded yet. Click "Download Model" in AI Settings.`)
        }

        if (await this.startWorker()) return true
        if (this.startErrorMessage) throw new Error(this.startErrorMessage)

        this.fallback = new TsttDriver({
            language: this.options.language || "en",
            transcriptStyle: this.options.transcriptStyle || "clean",
            inputProfile: this.options.inputProfile || "mic",
            ignoreInternalAudio: this.options.ignoreInternalAudio,
            denoiserMode: this.options.denoiserMode,
            denoiserModelPath: this.options.denoiserModelPath,
            modelDir: this.modelDir,
            tsttRuntimeDir: this.tsttRuntimeDir,
            worshipGate: this.options.worshipGate,
            onSegment: this.onSegment,
            onInterim: this.onInterim,
            onError: this.onError,
            onVadState: this.onVadState,
            onScene: this.onScene,
            onAudioHealth: this.onAudioHealth
        })
        await this.fallback.start()
        return true
    }

    async stop() {
        this.stopped = true
        this.clearStallTimer()

        const { child } = this
        this.child = null

        if (child) {
            try {
                this.post(child, { type: "stop" })
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, WORKER_FLUSH_TIMEOUT)
                    this.stoppedResolve = () => {
                        clearTimeout(timer)
                        resolve()
                    }
                })
            } catch {}
            try {
                child.kill()
            } catch {}
        }

        if (this.fallback) {
            await this.fallback.stop()
            this.fallback = null
        }
        return true
    }

    pause() {
        this.paused = true
        if (this.child) this.post(this.child, { type: "reset" })
        this.fallback?.resetBuffers()
        this.onVadState?.("listening")
    }

    resume() {
        if (this.child) this.post(this.child, { type: "reset" })
        this.fallback?.resetBuffers()
        this.paused = false
    }

    flush() {
        if (this.paused || this.stopped) return
        if (this.child) {
            this.post(this.child, { type: "flush" })
            return
        }
        this.fallback?.flush()
    }

    async getLoopback() {
        if (this.fallback) return this.fallback.getLoopback()
        if (!this.child) return null
        const reqId = ++this.loopbackSeq
        return new Promise<any>((resolve) => {
            const timer = setTimeout(() => {
                this.loopbackResolvers.delete(reqId)
                resolve(null)
            }, 1500)
            this.loopbackResolvers.set(reqId, (payload) => {
                clearTimeout(timer)
                resolve(payload)
            })
            this.post(this.child!, { type: "get_loopback", reqId })
        })
    }

    pushAudio(buffer: Uint8Array) {
        if (this.paused) return
        if (this.child) {
            this.post(this.child, { type: "audio", data: buffer, sentAt: Date.now() })
            return true
        }
        if (!this.fallback) return false
        this.fallback.pushAudio(buffer)
        return true
    }

    private async startWorker(): Promise<boolean> {
        let child: Electron.UtilityProcess
        try {
            const { utilityProcess } = require("electron") as typeof import("electron")
            if (!utilityProcess?.fork) return false
            child = utilityProcess.fork(path.join(__dirname, "./tsttWorker.js"), [], {
                serviceName: "FreeShow AI Ear (tstt)"
            })
        } catch (err) {
            console.error("[tstt] Could not spawn decode process:", err)
            return false
        }

        this.child = child
        this.lastWorkerMessageAt = Date.now()
        this.armStallWatchdog()

        child.on("message", (msg: TsttWorkerResponse) => this.handleWorkerMessage(msg))
        child.on("exit", (code) => {
            if (this.child !== child) return
            this.child = null
            this.readyResolve?.(false)
            this.stoppedResolve?.()
            if (!this.stopped) this.onError(`AI Ear process exited unexpectedly (code ${code})`)
        })

        this.post(child, {
            type: "start",
            language: this.options.language || "en",
            transcriptStyle: this.options.transcriptStyle || "clean",
            inputProfile: this.options.inputProfile || "mic",
            ignoreInternalAudio: this.options.ignoreInternalAudio,
            denoiserMode: this.options.denoiserMode,
            denoiserModelPath: this.options.denoiserModelPath,
            modelDir: this.modelDir,
            tsttRuntimeDir: this.tsttRuntimeDir,
            worshipGate: this.options.worshipGate
        })

        const ok = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
                this.readyResolve = null
                resolve(false)
            }, WORKER_START_TIMEOUT)
            this.readyResolve = (value: boolean) => {
                clearTimeout(timer)
                this.readyResolve = null
                resolve(value)
            }
        })

        if (!ok) {
            this.child = null
            try {
                child.kill()
            } catch {}
        }
        return ok
    }

    private handleWorkerMessage(message: TsttWorkerResponse) {
        if (!message || typeof message !== "object") return
        this.lastWorkerMessageAt = Date.now()

        const handlers: Record<string, () => void> = {
            segment: () => message.type === "segment" && this.onSegment(message.segment),
            interim: () => message.type === "interim" && this.onInterim?.(message.text),
            vad: () => message.type === "vad" && this.onVadState?.(message.vadState),
            scene: () => message.type === "scene" && this.onScene?.(message.scene),
            audio_health: () => message.type === "audio_health" && this.onAudioHealth?.(message.health),
            loopback: () => {
                if (message.type !== "loopback") return
                const resolver = this.loopbackResolvers.get(message.reqId)
                this.loopbackResolvers.delete(message.reqId)
                resolver?.(message.payload)
            },
            ready: () => this.readyResolve?.(true),
            stopped: () => this.stoppedResolve?.(),
            error: () => {
                if (message.type !== "error") return
                if (this.readyResolve) {
                    this.startErrorMessage = message.message
                    this.readyResolve(false)
                } else if (!this.stopped) {
                    this.onError(message.message)
                }
            }
        }

        handlers[message.type]?.()
    }

    private post(child: Electron.UtilityProcess, message: TsttWorkerRequest) {
        try {
            child.postMessage(message)
        } catch (err) {
            console.error("[tstt] Failed to reach decode process:", err)
        }
    }

    private clearStallTimer() {
        if (this.stallTimer) {
            clearInterval(this.stallTimer)
            this.stallTimer = null
        }
    }

    private armStallWatchdog() {
        this.clearStallTimer()
        this.stallTimer = setInterval(() => void this.checkStall(), WORKER_STALL_CHECK_INTERVAL)
        this.stallTimer.unref?.()
    }

    private async checkStall() {
        if (this.stopped || this.restarting || !this.child) return
        if (Date.now() - this.lastWorkerMessageAt < WORKER_STALL_TIMEOUT) return

        this.restarting = true
        console.info(`[tstt] Decode process went silent for ${Math.round((Date.now() - this.lastWorkerMessageAt) / 1000)}s - restarting`)

        const { child } = this
        this.child = null
        try {
            child?.kill()
        } catch {}
        this.onInterim?.("")

        try {
            const ok = await this.startWorker()
            if (!ok && !this.stopped) this.onError(this.startErrorMessage || "AI Ear process could not be restarted")
        } finally {
            this.restarting = false
        }
    }
}

import fs from "fs"
import path from "path"
import type { AudioHealthMetrics, SttEngineOptions } from "../../../types/ai/AiSettings"
import { ToMain } from "../../../types/IPC/ToMain"
import { sendToMain } from "../../IPC/main"
import { LocalModelManager } from "../setup/LocalModelManager"
import { aiRealtimeHub } from "../realtimeSocket"
import { isTsttModelId } from "../setup/models/sttModels"
import { AssemblyAiTranscriber } from "./models/AssemblyAiTranscriber"
import { CloudChunkedTranscriber } from "./models/CloudChunkedTranscriber"
import { DeepgramTranscriber } from "./models/DeepgramTranscriber"
import { ElevenLabsScribeTranscriber } from "./models/ElevenLabsScribeTranscriber"
import { RustSmartBridge } from "./RustSmartBridge"
import { SpeechmaticsTranscriber } from "./models/SpeechmaticsTranscriber"
import { TsttTranscriber } from "./models/TsttTranscriber"
import { filterForeignHallucinations, type DriverCallbacks, type SttScene, type TranscriberSegment, type TranscriptionDriver } from "./sttHelper"

type SttEngine = TranscriptionDriver
type SegmentListener = (segment: TranscriberSegment) => void

const sanitizeError = (msg: string) => msg.replace(/\s+/g, " ").trim().slice(0, 200)

export class SpeechToText {
    static transcriberEngine: SttEngine | null = null
    static sessionToken = 0
    private static segmentListeners = new Set<SegmentListener>()
    private static currentState: "idle" | "listening" | "paused" | "stopping" = "idle"
    private static currentVadState: "listening" | "speaking" | "processing" = "listening"
    private static currentScene: SttScene = "speech"
    private static currentSceneSubLabel = ""
    private static currentAudioHealth: AudioHealthMetrics | undefined

    static async listen(engine: string, options: SttEngineOptions): Promise<{ started: boolean; error?: string }> {
        await this.stopInternal(false)
        const token = ++this.sessionToken
        this.currentState = "idle"
        this.currentAudioHealth = undefined

        const resolvedOptions = await this.withResolvedDenoiser(options)
        const callbacks = this.createScopedCallbacks(token, resolvedOptions)
        const created = await this.createEngine(engine, resolvedOptions, callbacks)
        if ("error" in created) return { started: false, error: created.error }

        if (token !== this.sessionToken) {
            void created.transcriber.stop()
            return { started: false }
        }

        this.transcriberEngine = created.transcriber
        this.currentState = "listening"

        try {
            await this.transcriberEngine.start()
        } catch (err) {
            console.error("STT start failed:", err)
            if (token === this.sessionToken) await this.stopInternal(false)
            return { started: false, error: sanitizeError(String((err as Error)?.message || err)) }
        }

        if (token !== this.sessionToken || this.currentState !== "listening") return { started: false }

        this.currentVadState = "listening"
        this.currentScene = "speech"
        this.currentSceneSubLabel = ""
        sendToMain(ToMain.AI_STATUS, { state: "listening", vadState: "listening", scene: "speech", sceneSubLabel: "" })
        return { started: true }
    }

    static pause() {
        if (this.currentState !== "listening") return
        this.currentState = "paused"
        this.transcriberEngine?.pause?.()
        sendToMain(ToMain.AI_TRANSCRIPT, { text: "", interim: true })
        sendToMain(ToMain.AI_STATUS, { state: "paused", vadState: "listening", scene: this.currentScene, sceneSubLabel: this.currentSceneSubLabel })
    }

    static resume() {
        if (this.currentState !== "paused" || !this.transcriberEngine) return
        this.currentState = "listening"
        this.transcriberEngine.resume?.()
        sendToMain(ToMain.AI_STATUS, { state: "listening", vadState: this.currentVadState, scene: this.currentScene, sceneSubLabel: this.currentSceneSubLabel })
    }

    static updateSceneHint(scene: SttScene, subLabel = "") {
        this.currentScene = scene
        this.currentSceneSubLabel = subLabel
        if (this.currentState !== "listening") return
        sendToMain(ToMain.AI_STATUS, { state: "listening", vadState: this.currentVadState, scene, sceneSubLabel: subLabel })
    }

    static stop() {
        void this.stopInternal(true)
    }

    static flush() {
        if (this.currentState !== "listening") return
        this.transcriberEngine?.flush?.()
    }

    static async getAudioLoopback() {
        const res = await this.transcriberEngine?.getLoopback?.()
        return res || { sampleRate: 16000, health: this.currentAudioHealth }
    }

    private static async withResolvedDenoiser(options: SttEngineOptions): Promise<SttEngineOptions> {
        const wanted = options.denoiserMode || "off"
        if (wanted === "off") return { ...options, denoiserMode: "off" }

        const checkCandidate = async (mode: "gtcrn" | "dpdfnet", pkgId: string, filename: string) => {
            const st = await LocalModelManager.getStatus(pkgId)
            if (st.ready && st.localPath) {
                const full = path.join(st.localPath, filename)
                if (fs.existsSync(full)) return { mode, modelPath: full }
            }
            return null
        }

        const primary =
            wanted === "dpdfnet"
                ? (await checkCandidate("dpdfnet", "dpdfnet-denoiser", "dpdfnet_baseline.onnx")) || (await checkCandidate("gtcrn", "gtcrn-denoiser", "gtcrn_simple.onnx"))
                : (await checkCandidate("gtcrn", "gtcrn-denoiser", "gtcrn_simple.onnx")) || (await checkCandidate("dpdfnet", "dpdfnet-denoiser", "dpdfnet_baseline.onnx"))

        if (!primary) return { ...options, denoiserMode: "off" }
        return { ...options, denoiserMode: primary.mode, denoiserModelPath: primary.modelPath }
    }

    private static async stopInternal(emitStatus: boolean) {
        this.sessionToken++
        this.currentState = "stopping"
        const active = this.transcriberEngine
        this.transcriberEngine = null
        if (!active) {
            this.currentState = "idle"
            if (emitStatus) sendToMain(ToMain.AI_STATUS, { state: "stopped" })
            return
        }

        try {
            await active.stop()
        } catch (err) {
            console.error("Error stopping STT engine:", err)
        }

        this.currentState = "idle"
        sendToMain(ToMain.AI_TRANSCRIPT, { text: "", interim: true })
        if (emitStatus) sendToMain(ToMain.AI_STATUS, { state: "stopped" })
    }

    static pushAudio(buffer: Uint8Array) {
        if (this.currentState !== "listening") return
        this.transcriberEngine?.pushAudio(buffer)
    }

    protected static async createEngine(
        engine: string,
        options: SttEngineOptions,
        callbacks: DriverCallbacks
    ): Promise<{ transcriber: SttEngine } | { error: string }> {
        const modelId = options.model || engine

        if (modelId === "speechmatics-realtime" || engine === "speechmatics") {
            return {
                transcriber: new SpeechmaticsTranscriber(
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene
                )
            }
        }

        if (modelId === "assemblyai-v3" || engine === "assemblyai") {
            return {
                transcriber: new AssemblyAiTranscriber(
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene
                )
            }
        }

        if (modelId === "elevenlabs-scribe-live" || engine === "elevenlabs") {
            return {
                transcriber: new ElevenLabsScribeTranscriber(
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene
                )
            }
        }

        if (
            modelId.startsWith("tinyasr-") ||
            modelId === "miskal-en" ||
            modelId === "kirinki-110m" ||
            modelId === "peel-listen-1" ||
            modelId.startsWith("sherpa-") ||
            engine === "tinyasr" ||
            engine === "miskal" ||
            engine === "kirinki" ||
            engine === "sherpa"
        ) {
            return {
                transcriber: new RustSmartBridge(
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene,
                    callbacks.onAudioHealth,
                    callbacks.onScripture
                )
            }
        }

        if (modelId === "deepgram-nova-3" || engine === "deepgram-nova-3" || engine === "deepgram") {
            return {
                transcriber: new DeepgramTranscriber(
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene
                )
            }
        }

        if (modelId === "groq-whisper-turbo" || engine === "groq") {
            return {
                transcriber: new CloudChunkedTranscriber(
                    "groq",
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene,
                    callbacks.onAudioHealth
                )
            }
        }

        if (modelId === "openai-transcribe" || engine === "openai") {
            return {
                transcriber: new CloudChunkedTranscriber(
                    "openai",
                    options,
                    callbacks.onSegment,
                    callbacks.onError,
                    callbacks.onInterim,
                    callbacks.onVadState,
                    callbacks.onScene,
                    callbacks.onAudioHealth
                )
            }
        }

        const requestedModel = options.model && isTsttModelId(options.model) ? options.model : isTsttModelId(engine) ? engine : "cohere-nano-q4"

        return {
            transcriber: new TsttTranscriber(
                { ...options, model: requestedModel },
                callbacks.onSegment,
                callbacks.onError,
                callbacks.onInterim,
                callbacks.onVadState,
                callbacks.onScene,
                callbacks.onAudioHealth
            )
        }
    }

    static addSegmentListener = (listener: SegmentListener) => this.segmentListeners.add(listener)
    static removeSegmentListener = (listener: SegmentListener) => this.segmentListeners.delete(listener)

    private static createScopedCallbacks(token: number, options: SttEngineOptions): DriverCallbacks {
        const lang = options.language || "en"
        const strictEn = options.strictEnglishGuard !== false

        return {
            onSegment: (segment) => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                const guardedText = filterForeignHallucinations(segment.text, segment.language || lang, strictEn)
                if (!guardedText) return
                const cleanSegment: TranscriberSegment = {
                    ...segment,
                    text: guardedText,
                    crowdReaction: segment.crowdReaction || this.currentScene === "crowd_reaction",
                    prayer: segment.prayer || this.currentScene === "prayer",
                    music: segment.music || this.currentScene === "worship"
                }
                const transcriptPayload = { ...cleanSegment, emittedAt: Date.now() }
                sendToMain(ToMain.AI_TRANSCRIPT, transcriptPayload)
                aiRealtimeHub.broadcast("stt_transcript", transcriptPayload)
                this.segmentListeners.forEach((listener) => listener(cleanSegment))
            },
            onInterim: (text, lockedPrefix) => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                const guarded = text ? filterForeignHallucinations(text, lang, strictEn) : ""
                const interimPayload = { text: guarded, interim: true, ...(lockedPrefix ? { lockedPrefix } : {}), emittedAt: Date.now() }
                sendToMain(ToMain.AI_TRANSCRIPT, interimPayload)
                aiRealtimeHub.broadcast("stt_transcript", interimPayload)
            },
            onVadState: (vadState) => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                this.currentVadState = vadState
                const statusPayload = { state: "listening" as const, vadState, scene: this.currentScene, sceneSubLabel: this.currentSceneSubLabel, audioHealth: this.currentAudioHealth }
                sendToMain(ToMain.AI_STATUS, statusPayload)
                aiRealtimeHub.broadcast("stt_status", statusPayload)
            },
            onScene: (scene, subLabel = "") => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                this.currentScene = scene
                this.currentSceneSubLabel = subLabel
                sendToMain(ToMain.AI_STATUS, { state: "listening", vadState: this.currentVadState, scene, sceneSubLabel: subLabel, audioHealth: this.currentAudioHealth })
            },
            onAudioHealth: (audioHealth) => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                this.currentAudioHealth = audioHealth
                sendToMain(ToMain.AI_STATUS, {
                    state: "listening",
                    vadState: this.currentVadState,
                    scene: this.currentScene,
                    sceneSubLabel: this.currentSceneSubLabel,
                    audioHealth
                })
            },
            onError: (message) => {
                if (token !== this.sessionToken) return
                console.error("STT error:", message)
                void this.stopInternal(false)
                sendToMain(ToMain.AI_STATUS, { state: "error", message: sanitizeError(message) })
            },
            onScripture: (ev) => {
                if (token !== this.sessionToken || this.currentState !== "listening") return
                sendToMain(ToMain.AI_SCRIPTURE, ev)
            }
        }
    }
}

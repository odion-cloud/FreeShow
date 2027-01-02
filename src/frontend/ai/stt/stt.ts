import { get, writable } from "svelte/store"
import { MicVAD } from "@ricky0123/vad-web"
import { AudioHealthTracker } from "../../../electron/ai/stt/audioPipeline"
import { filterForeignHallucinations } from "../../../electron/ai/stt/sttHelper"
import type { AudioHealthMetrics, SttEngineOptions, SttModelVariant } from "../../../types/ai/AiSettings"
import { Main } from "../../../types/IPC/Main"
import { requestMain, sendMain } from "../../IPC/main"
import { addAiActivityLog, ai, aiScene, aiSceneMeta, aiSttStatus, sttTempDisabled, vadState } from "../../stores"
import { newToast } from "../../utils/common"
import { buildPlainKeyterms } from "../scripture/churchLexicon"
import { sharedSceneHost } from "./noiseAndScenePipeline"
import { resolveAudioCaptureSources, resolveIgnoreInternalAudio, SttTelemetry } from "./sttTelemetry"
export { resolveAudioCaptureSources, resolveIgnoreInternalAudio } from "./sttTelemetry"
import { Transcript } from "./transcript"
import { PastorVoiceLock } from "./voiceLock"

export const audioLevelStore = writable<number>(0.0)

const TSTT_VARIANTS = new Set<string>(["cohere-nano-q4"])
const TINYASR_VARIANTS = new Set<string>(["tinyasr-en"])
const SHERPA_VARIANTS = new Set<string>(["peel-listen-1", "sherpa-parakeet-v2-en"])
const EARSHOT_VARIANTS = new Set<string>(["earshot-nano-q4"])
const CLOUD_VARIANTS = new Set<string>(["speechmatics-realtime", "assemblyai-v3", "elevenlabs-scribe-live", "deepgram-nova-3", "groq-whisper-turbo", "openai-transcribe"])

// Graceful migration map for users whose saved settings.json still points to a pruned model
const PRUNED_VARIANT_FALLBACK: Record<string, SttModelVariant> = {
    "tinyasr-spark-en": "tinyasr-en",
    "miskal-en": "tinyasr-en",
    "kirinki-110m": "peel-listen-1",
    "earshot-large-q4": "earshot-nano-q4",
    "cohere-nano-q8": "cohere-nano-q4",
    "tstt-accurate": "peel-listen-1",
    "tstt-tiny": "tinyasr-en",
    "sherpa-zipformer-en": "peel-listen-1",
    "sherpa-zipformer-kroko": "peel-listen-1",
    "sherpa-zipformer-20m": "tinyasr-en",
    "sherpa-nemotron-160ms": "peel-listen-1",
    "sherpa-nemotron-en": "peel-listen-1",
    "sherpa-nemotron-80ms": "peel-listen-1",
    "sherpa-parakeet-110m-ctc": "peel-listen-1",
    "sherpa-sensevoice-int8": "peel-listen-1"
}

const MUSIC_WORDS_RE = /\b(music|musical|singing|sung|song|songs|instrumental|humming|chanting|applause|cheering)\b/i
const isMusicLabel = (text: string): boolean => {
    if (/[♪♫]/.test(text)) return true
    const labels = text.match(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[[(*][^\])*]*$/g)
    return Boolean(labels?.some((l) => MUSIC_WORDS_RE.test(l)))
}

const importRuntime = new Function("u", "return import(u)") as (url: string) => Promise<any>

export function resolveSttVariant(): SttModelVariant {
    const raw = get(ai)?.stt?.modelVariant
    if (
        raw &&
        (SHERPA_VARIANTS.has(raw) ||
            TINYASR_VARIANTS.has(raw) ||
            CLOUD_VARIANTS.has(raw) ||
            EARSHOT_VARIANTS.has(raw) ||
            TSTT_VARIANTS.has(raw))
    ) {
        return raw as SttModelVariant
    }
    if (raw && PRUNED_VARIANT_FALLBACK[raw]) {
        return PRUNED_VARIANT_FALLBACK[raw]
    }
    return "peel-listen-1"
}

export function isEarshotVariant(variant: string = resolveSttVariant()): boolean {
    return EARSHOT_VARIANTS.has(variant)
}

export function resolveSttEngine(): string {
    const variant = resolveSttVariant()
    if (TINYASR_VARIANTS.has(variant)) return "tinyasr"
    if (SHERPA_VARIANTS.has(variant)) return "sherpa"
    if (variant === "speechmatics-realtime") return "speechmatics"
    if (variant === "assemblyai-v3") return "assemblyai"
    if (variant === "elevenlabs-scribe-live") return "elevenlabs"
    if (variant === "deepgram-nova-3") return "deepgram"
    if (variant === "groq-whisper-turbo") return "groq"
    if (variant === "openai-transcribe") return "openai"
    return isEarshotVariant(variant) ? "earshot" : "tstt"
}

export function resolveSttOptions(): SttEngineOptions {
    const stt = get(ai)?.stt
    const variant = resolveSttVariant()
    const engine = resolveSttEngine()
    const base = stt?.engineOptions?.[engine] || {}
    return {
        ...base,
        mode: "streaming",
        inputProfile: stt?.inputProfile || base.inputProfile || "mic",
        ignoreInternalAudio: resolveIgnoreInternalAudio(stt),
        transcriptDisplayMode: stt?.transcriptDisplayMode || base.transcriptDisplayMode || "word_streaming",
        noiseSuppression: stt?.noiseSuppression ?? base.noiseSuppression ?? false,
        denoiserMode: stt?.denoiserMode || "off",
        vadSensitivity: stt?.vadSensitivity ?? base.vadSensitivity ?? 0.36,
        worshipGate: stt?.worshipGate ?? base.worshipGate ?? true,
        worshipMode: stt?.worshipMode || base.worshipMode || "dsp",
        crowdReactionFilter: stt?.crowdReactionFilter ?? base.crowdReactionFilter ?? true,
        prayerModeDetection: stt?.prayerModeDetection ?? base.prayerModeDetection ?? true,
        transcriptStyle: stt?.transcriptStyle || base.transcriptStyle || "clean",
        model: variant,
        language: stt?.language || base.language || "en",
        strictEnglishGuard: stt?.strictEnglishGuard ?? base.strictEnglishGuard ?? true,
        pastorNames: stt?.pastorNames || base.pastorNames || [],
        customChurchTerms: stt?.customChurchTerms || base.customChurchTerms || [],
        keyterms: buildPlainKeyterms({ pastorNames: stt?.pastorNames || base.pastorNames, customChurchTerms: stt?.customChurchTerms || base.customChurchTerms }, 85),
        speechmaticsRegion: stt?.speechmaticsRegion || base.speechmaticsRegion || "global",
        assemblyRegion: stt?.assemblyRegion || base.assemblyRegion || "global"
    }
}

function dbToLinearGain(db: number): number {
    const clamped = Math.max(-12, Math.min(18, Number.isFinite(db) ? db : 0))
    return Math.pow(10, clamped / 20)
}

type AudioLevelCallback = (level: number) => void

export class SpeechToText {
    private static ac: AudioContext | null = null
    private static stream: MediaStream | null = null
    private static systemStream: MediaStream | null = null
    private static sourceNode: MediaStreamAudioSourceNode | null = null
    private static micGainNode: GainNode | null = null
    private static systemSourceNode: MediaStreamAudioSourceNode | null = null
    private static captureNode: AudioWorkletNode | null = null
    private static silentGainNode: GainNode | null = null
    private static vadDestNode: MediaStreamAudioDestinationNode | null = null
    private static sileroVad: MicVAD | null = null
    private static sceneHost = sharedSceneHost
    private static earshotHealth = new AudioHealthTracker()
    private static lastEarshotHealthAt = 0
    private static lastLocalWakeAt = 0
    private static lastSceneLogAt = 0
    private static lastSceneEvalAt = 0
    private static lastSceneWorshipLocked = false
    private static lastUiAudioLevel = -1
    private static lastUiLevelEmitAt = 0

    private static listeners = new Set<AudioLevelCallback>()
    private static lastSentAt = 0
    private static readonly MIN_SEND_INTERVAL_MS = 18

    private static sessionToken = 0
    private static isPaused = false
    private static loadedEngineSignature = ""
    private static lastVadSpeechAt = 0
    private static sileroSpeechActive = false
    private static sileroVadAlive = false
    private static wasSpeechGateOpen = false
    private static activeAecMode: "all" | "browser" | "off" | "unknown" = "unknown"
    private static vadPreRollQueue: Array<{ buffer: Uint8Array; isSpeech: boolean }> = []
    private static ipcPcmQueue: Uint8Array[] = []
    private static ipcPcmBytes = 0
    private static readonly IPC_COALESCE_BYTES = 1920 // 60ms @ 16kHz PCM16 cuts renderer->main IPC traffic 3x without hurting latency
    private static lastVoiceCheckAt = 0
    private static voiceLockRejecting = false
    private static enrollingBuffers: Float32Array[] | null = null
    private static enrollingResolve: ((r: { ok: boolean; error?: string }) => void) | null = null

    // Earshot WebGPU warm cache
    private static earshotModels: any = null
    private static earshotSpeech: any = null
    private static earshotLoadedVariant = ""
    private static earshotSession: any = null

    private static flushIpcPcmQueue() {
        if (!this.ipcPcmBytes) {
            this.ipcPcmQueue = []
            return
        }
        const payload =
            this.ipcPcmQueue.length === 1
                ? this.ipcPcmQueue[0]
                : (() => {
                      const out = new Uint8Array(this.ipcPcmBytes)
                      let offset = 0
                      for (const chunk of this.ipcPcmQueue) {
                          out.set(chunk, offset)
                          offset += chunk.length
                      }
                      return out
                  })()
        this.ipcPcmQueue = []
        this.ipcPcmBytes = 0
        sendMain(Main.AI_AUDIO_DATA, { buffer: payload })
    }

    private static enqueueIpcPcm(buffer: Uint8Array, immediate = false) {
        if (immediate) {
            this.flushIpcPcmQueue()
            sendMain(Main.AI_AUDIO_DATA, { buffer })
            return
        }
        this.ipcPcmQueue.push(buffer)
        this.ipcPcmBytes += buffer.byteLength
        if (this.ipcPcmBytes >= this.IPC_COALESCE_BYTES) {
            this.flushIpcPcmQueue()
        }
    }

    private static getEngineSignature(): string {
        const stt = get(ai)?.stt
        return `${resolveSttVariant()}:${stt?.language || "en"}:${stt?.transcriptStyle || "clean"}:${stt?.inputProfile || "mic"}:${stt?.worshipGate !== false}`
    }

    static async enable(): Promise<{ ok: boolean; error?: string; aborted?: boolean }> {
        const operationId = ++this.sessionToken
        this.isPaused = false
        sttTempDisabled.set(false)
        this.sceneHost.fsm.reset()
        Transcript.resetPendingBuffers()
        aiScene.set("speech")
        aiSceneMeta.set({ subLabel: "", crowdCount: 0, changedAt: Date.now() })

        const sources = resolveAudioCaptureSources(get(ai)?.stt)
        if (!sources.recordMic && !sources.recordSystemAudio) {
            const msg = "Enable Record Microphone Sound or Record Device Sound in Settings → Smart."
            this.disable()
            aiSttStatus.set({ state: "error", message: msg })
            return { ok: false, error: msg }
        }

        const variant = resolveSttVariant()
        aiSttStatus.set({ state: "starting", message: `Starting ${variant}...` })
        if (isEarshotVariant(variant)) {
            this.loadedEngineSignature = this.getEngineSignature()
            return this.enableEarshot(variant, operationId)
        }

        await this.stopEarshotSession()

        // Start STT engine FIRST without opening mic yet — avoids double getUserMedia/AudioContext teardown!
        aiSttStatus.set({ state: "starting", message: `Loading ${variant} engine...` })
        this.ipcPcmQueue = []
        this.ipcPcmBytes = 0
        this.vadPreRollQueue = []
        const started = await this.restartEngine(operationId, true)
        if (operationId !== this.sessionToken) {
            this.stopCapture()
            return { ok: false, aborted: true }
        }
        if (!started.ok) {
            this.stopCapture()
            aiSttStatus.set({ state: "error", message: started.error || `Could not start ${variant}.` })
            return started
        }

        aiSttStatus.set({ state: "starting", message: "Connecting microphone..." })
        this.ipcPcmQueue = []
        this.ipcPcmBytes = 0
        this.vadPreRollQueue = []
        const captured = await this.restartCapture(operationId)
        if (operationId !== this.sessionToken) {
            this.stopCapture()
            return { ok: false, aborted: true }
        }
        if (!captured.ok) {
            sendMain(Main.AI_LISTEN_STOP)
            aiSttStatus.set({ state: "error", message: captured.error || "Could not access microphone." })
            return captured
        }

        // Explicitly restore "listening" after mic capture connects (above set "starting: Connecting microphone..." after AI_LISTEN_START)
        aiSttStatus.set({ state: "listening", message: "", aecMode: this.activeAecMode })
        vadState.set("listening")
        return { ok: true }
    }

    /**
     * Pause and Stop perform the exact same clean shutdown & audio buffer flush
     * so no lingering words ever transcribe after pausing or on the next start.
     */
    static pause() {
        sttTempDisabled.set(true)
        this.disable()
        addAiActivityLog("info", "stt", "Listening stopped & audio buffers flushed.")
    }

    static async resume() {
        return this.enable()
    }

    /** Captures 10s of pulpit audio from the active capture graph to enroll WeSpeaker Pastor Voice Lock. */
    static async enrollPastorVoice(durationMs = 10000): Promise<{ ok: boolean; error?: string }> {
        if (!this.ac || !this.captureNode) {
            const cap = await this.restartCapture()
            if (!cap.ok) return { ok: false, error: cap.error || "Microphone not available." }
        }
        const okModel = await PastorVoiceLock.ensureLoaded()
        if (!okModel) {
            return { ok: false, error: "Download 'Pastor Voice Lock (27 MB)' in Settings → Smart → Models first." }
        }

        return new Promise((resolve) => {
            this.enrollingBuffers = []
            this.enrollingResolve = resolve
            setTimeout(async () => {
                const chunks = this.enrollingBuffers
                const fin = this.enrollingResolve
                this.enrollingBuffers = null
                this.enrollingResolve = null
                if (!chunks || !fin) return

                const total = chunks.reduce((acc, c) => acc + c.length, 0)
                const combined = new Float32Array(total)
                let offset = 0
                for (const c of chunks) {
                    combined.set(c, offset)
                    offset += c.length
                }
                const res = await PastorVoiceLock.enrollFromSamples(combined)
                fin(res)
            }, durationMs)
        })
    }

    private static async loadEarshotSpeech(variant: SttModelVariant, operationId: number) {
        const status = await requestMain(Main.AI_GET_STATUS, { engineId: variant })
        if (!status?.[variant]?.ready) {
            throw new Error(`Ear model (${variant}) is not downloaded yet. Install it in Settings → Smart → Models.`)
        }

        if (this.earshotSpeech && this.earshotLoadedVariant === variant) {
            return this.earshotSpeech
        }

        const baseUrl = new URL("./assets/earshot/", window.location.href).href
        const engineMod = await importRuntime(`${baseUrl}engine.js`)
        if (operationId !== this.sessionToken) return null

        if (!this.earshotModels) {
            this.earshotModels = await engineMod.openModels()
            if (operationId !== this.sessionToken) return null
        }

        aiSttStatus.set({ state: "starting", message: "Loading WebGPU model files..." })
        const modelDir = `freeshow-ai://bin/stt-models/${variant}/`
        this.earshotSpeech = await engineMod.Speech.load(this.earshotModels, {
            base: baseUrl,
            dir: modelDir,
            device: "auto"
        })
        if (operationId !== this.sessionToken) return null
        console.info("[Earshot] Backend active:", {
            device: this.earshotSpeech?.info?.device,
            decoderDevice: this.earshotSpeech?.info?.decoderDevice,
            encoderFile: this.earshotSpeech?.info?.encoderFile,
            customDecoder: this.earshotSpeech?.info?.customDecoder,
            encoderError: this.earshotSpeech?.info?.encoderError || null
        })

        if (this.earshotSpeech?.info?.device === "webgpu") {
            aiSttStatus.set({ state: "starting", message: "Warming up GPU shaders (first load takes a few seconds)..." })
            await this.earshotSpeech.transcribeChunk(new Float32Array(4800), { language: "en", mode: "clean", timestamps: false }).catch(() => {})
            if (operationId !== this.sessionToken) return null
        }

        this.earshotLoadedVariant = variant
        return this.earshotSpeech
    }

    private static async enableEarshot(variant: SttModelVariant, operationId: number) {
        this.stopCapture()
        sendMain(Main.AI_LISTEN_STOP)
        await this.stopEarshotSession()

        const sources = resolveAudioCaptureSources(get(ai)?.stt)
        if (!sources.recordMic && !sources.recordSystemAudio) {
            const msg = "Enable Record Microphone Sound or Record Device Sound in Settings → Smart."
            aiSttStatus.set({ state: "error", message: msg })
            return { ok: false, error: msg }
        }

        try {
            vadState.set("listening")
            aiSttStatus.set({ state: "starting", message: "Loading WebGPU model..." })
            const speech = await this.loadEarshotSpeech(variant, operationId)
            if (!speech || operationId !== this.sessionToken) return { ok: false, aborted: true }

            const baseUrl = new URL("./assets/earshot/", window.location.href).href
            const liveMod = await importRuntime(`${baseUrl}live.js`)
            if (operationId !== this.sessionToken) return { ok: false, aborted: true }

            const options = resolveSttOptions()
            const savedDeviceId = get(ai).stt?.micDeviceId || ""
            const deviceId = await this.resolveMicDeviceId(savedDeviceId)
            if (operationId !== this.sessionToken) return { ok: false, aborted: true }

            if (deviceId && deviceId !== savedDeviceId) {
                const currentAi = get(ai)
                if (currentAi?.stt) currentAi.stt.micDeviceId = deviceId
            }

            if (options.worshipMode !== "off" && options.worshipMode !== "dsp") {
                void requestMain(Main.AI_GET_STATUS, { engineId: "yamnet-scene" }).then((st) => {
                    if (st?.["yamnet-scene"]?.ready && operationId === this.sessionToken) {
                        void this.sceneHost.warmup(true)
                    }
                })
            }

            const rawLang = (options.language || "en").trim().toLowerCase()
            const lang = !rawLang || rawLang === "auto" ? (options.strictEnglishGuard !== false ? "en" : null) : rawLang.split(/[-_]/)[0] || "en"
            const guardLang = lang || "en"
            const strictGuard = options.strictEnglishGuard !== false
            const mode = options.transcriptStyle === "verbatim" ? "verbatim" : "clean"
            const worshipGate = options.worshipGate !== false

            let lastTentative = ""
            this.earshotHealth.reset()
            this.lastEarshotHealthAt = 0

            const session = new liveMod.LiveSession(speech, {
                language: lang,
                mode,
                timestamps: false,
                recordAudio: false,
                maxFinals: 30,
                onFinal: (seg: any) => {
                    if (this.isPaused || operationId !== this.sessionToken || this.earshotSession !== session) return
                    const rawText = String(seg?.text || "").trim()
                    if (!rawText) return
                    const durMs = Math.max(0, Math.round(((seg.end || 0) - (seg.start || 0)) * 1000))
                    const text = filterForeignHallucinations(rawText, guardLang, strictGuard, { durationMs: durMs })
                    if (!text) return
                    const music = (worshipGate && isMusicLabel(text)) || get(aiScene) === "worship"
                    Transcript.push({
                        text,
                        startMs: Math.round((seg.start || 0) * 1000),
                        endMs: Math.round((seg.end || 0) * 1000),
                        utteranceEnd: true,
                        music,
                        language: guardLang
                    })
                },
                onLevel: (level: number) => this.emitAudioLevel(Math.min(1, level * 4.5)),
                onFrame: (_sec: number, _rms: number, isSpeech: boolean, pcmFrame?: Float32Array) => {
                    if (this.isPaused || operationId !== this.sessionToken || this.earshotSession !== session) return
                    if (pcmFrame instanceof Float32Array) {
                        this.evaluateAcousticScene(pcmFrame)
                        this.earshotHealth.record(pcmFrame, pcmFrame, isSpeech)
                        const now = Date.now()
                        if (now - this.lastEarshotHealthAt >= 950) {
                            this.lastEarshotHealthAt = now
                            const health = this.earshotHealth.getMetrics("off", true)
                            aiSttStatus.update((s) => ({ ...s, audioHealth: health }))
                        }
                    }
                    const nextVad = session.queue?.length ? "processing" : isSpeech ? "speaking" : "listening"
                    if (get(vadState) !== nextVad) vadState.set(nextVad)
                },
                onUpdate: ({ tentative, lockedPrefix, error }: { finals?: any[]; tentative: string; lockedPrefix?: string; error?: unknown }) => {
                    if (error) {
                        const msg = String((error as Error)?.message || error)
                        aiSttStatus.set({ state: "error", message: msg })
                        return
                    }
                    if (this.isPaused || operationId !== this.sessionToken || this.earshotSession !== session) return

                    const rawTentative = String(tentative || "").trim()
                    const cleanTentative = rawTentative ? filterForeignHallucinations(rawTentative, guardLang, strictGuard, { isInterim: true }) : ""
                    if (cleanTentative !== lastTentative) {
                        lastTentative = cleanTentative
                        if (!(worshipGate && (isMusicLabel(cleanTentative) || get(aiScene) === "worship"))) {
                            Transcript.push({ text: cleanTentative, interim: true, lockedPrefix: lockedPrefix || undefined, language: guardLang })
                        }
                    }
                }
            })

            this.earshotSession = session
            await session.start({
                deviceId: deviceId || null,
                noiseCleanup: false,
                mic: sources.recordMic,
                system: sources.recordSystemAudio,
                echoCancellation: sources.ignoreInternalAudio ? "all" : false
            })
            if (operationId !== this.sessionToken) {
                if (this.earshotSession === session) this.earshotSession = null
                await session.stop().catch(() => {})
                return { ok: false, aborted: true }
            }

            aiScene.set("speech")
            vadState.set("listening")
            aiSttStatus.set({ state: "listening", message: "" })
            return { ok: true }
        } catch (err) {
            await this.stopEarshotSession()
            const msg = String((err as Error)?.message || err)
            vadState.set("listening")
            aiSttStatus.set({ state: "error", message: msg })
            return { ok: false, error: msg }
        }
    }

    private static async stopEarshotSession() {
        const session = this.earshotSession
        this.earshotSession = null
        if (session) {
            try {
                await session.stop()
            } catch {}
        }
    }

    static async restartEngine(operationId?: number, skipCapture = false): Promise<{ ok: boolean; error?: string; aborted?: boolean }> {
        const token = operationId ?? ++this.sessionToken
        this.isPaused = false
        this.vadPreRollQueue = []
        this.lastVadSpeechAt = 0
        this.sileroSpeechActive = false
        Transcript.resetPendingBuffers()
        this.captureNode?.port.postMessage({ reset: true })

        const variant = resolveSttVariant()
        this.loadedEngineSignature = this.getEngineSignature()

        if (isEarshotVariant(variant)) {
            return this.enableEarshot(variant, token)
        }

        await this.stopEarshotSession()
        if (this.earshotSpeech || this.earshotModels) {
            try {
                await this.earshotModels?.close?.()
            } catch {}
            this.earshotModels = null
            this.earshotSpeech = null
            this.earshotLoadedVariant = ""
        }
        if (!skipCapture && !this.ac) {
            const cap = await this.restartCapture(token)
            if (!cap.ok) return cap
        }

        const engine = resolveSttEngine()
        const engineOptions = resolveSttOptions()
        SttTelemetry.setEngine(`${variant}:${engine}`)
        aiSttStatus.set({ state: "starting", message: `Loading ${variant}...`, aecMode: this.activeAecMode })

        const result = await requestMain(Main.AI_LISTEN_START, { engine, engineOptions }, undefined, 60000)

        if (token !== this.sessionToken) return { ok: false, aborted: true }
        if (!result?.started) {
            aiSttStatus.set({ state: "error", message: result?.error || `Failed to start ${variant}`, aecMode: this.activeAecMode })
            return { ok: false, error: result?.error }
        }

        if (!skipCapture) {
            aiSttStatus.set({ state: "listening", message: "", aecMode: this.activeAecMode })
            vadState.set("listening")
        }
        return { ok: true }
    }

    static async restartCapture(operationId?: number) {
        const token = operationId ?? ++this.sessionToken
        if (isEarshotVariant()) {
            return this.enableEarshot(resolveSttVariant(), token)
        }

        this.stopCapture()

        const sources = resolveAudioCaptureSources(get(ai)?.stt)
        if (!sources.recordMic && !sources.recordSystemAudio) {
            const msg = "Enable Record Microphone Sound or Record Device Sound in Settings → Smart."
            sendMain(Main.AI_LISTEN_STOP)
            await this.stopEarshotSession()
            aiSttStatus.set({ state: "stopped", message: msg })
            vadState.set("listening")
            return { ok: false, error: msg }
        }

        let micStream: MediaStream | null = null
        let sysStream: MediaStream | null = null

        if (sources.recordMic) {
            const savedDeviceId = get(ai).stt?.micDeviceId || ""
            const deviceId = await this.resolveMicDeviceId(savedDeviceId)
            if (token !== this.sessionToken) return { ok: false, aborted: true }

            if (deviceId && deviceId !== savedDeviceId) {
                const currentAi = get(ai)
                if (currentAi?.stt) currentAi.stt.micDeviceId = deviceId
            }

            micStream = await this.getMicStream(deviceId)
            if (token !== this.sessionToken) {
                micStream?.getTracks().forEach((track) => track.stop())
                return { ok: false, aborted: true }
            }
            if (!micStream && !sources.recordSystemAudio) {
                return { ok: false, error: "No microphone access" }
            }
        }

        if (sources.recordSystemAudio) {
            sysStream = await this.getSystemAudioStream()
            if (token !== this.sessionToken) {
                micStream?.getTracks().forEach((t) => t.stop())
                sysStream?.getTracks().forEach((t) => t.stop())
                return { ok: false, aborted: true }
            }
            if (!sysStream && !micStream) {
                return { ok: false, error: "Could not capture device/system sound" }
            }
        }

        this.stream = micStream
        this.systemStream = sysStream
        const ac = await this.captureAudioContext(micStream, sysStream, token)

        if (token !== this.sessionToken) {
            this.stopCapture()
            return { ok: false, aborted: true }
        }

        if (!ac) return { ok: false, error: "Could not create audio context" }

        return { ok: true }
    }

    static async getSystemAudioStream(): Promise<MediaStream | null> {
        try {
            const displayStream = await navigator.mediaDevices.getDisplayMedia({
                audio: true,
                video: true
            })
            displayStream.getVideoTracks().forEach((t) => t.stop())
            const audioTracks = displayStream.getAudioTracks()
            if (!audioTracks.length) {
                displayStream.getTracks().forEach((t) => t.stop())
                console.warn("[STT] Device/system capture returned no audio tracks.")
                return null
            }
            return new MediaStream(audioTracks)
        } catch (err) {
            console.error("[STT] Failed to capture device/system sound:", err)
            return null
        }
    }

    static disable() {
        this.sessionToken++
        this.isPaused = false
        this.ipcPcmQueue = []
        this.ipcPcmBytes = 0
        this.vadPreRollQueue = []
        this.enrollingBuffers = null
        Transcript.resetPendingBuffers()
        void this.stopEarshotSession()
        sendMain(Main.AI_LISTEN_STOP)
        this.stopCapture()
        vadState.set("listening")
        aiScene.set("speech")
        aiSttStatus.set({ state: "stopped" })
    }

    static async resolveMicDeviceId(saved: string): Promise<string> {
        try {
            const devices = await navigator.mediaDevices.enumerateDevices()
            const inputs = devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "default")
            if (!inputs.length) return saved
            if (saved && inputs.some((d) => d.deviceId === saved)) return saved
            const virtualDefault = devices.find((d) => d.deviceId === "default")
            const systemDefault = virtualDefault?.groupId ? inputs.find((d) => d.groupId === virtualDefault.groupId) : undefined
            return systemDefault?.deviceId || inputs[0].deviceId
        } catch (err) {
            console.error("Could not enumerate microphones:", err)
            return saved
        }
    }

    static setMicGainDb(db: number) {
        if (!this.micGainNode || !this.ac || this.ac.state === "closed") return
        try {
            this.micGainNode.gain.setTargetAtTime(dbToLinearGain(db), this.ac.currentTime, 0.015)
        } catch {}
    }

    static async getMicStream(deviceId = "", retries = 3, delayMs = 150, allowSystemAec = true, allowFallback = true): Promise<MediaStream | null> {
        const stt = get(ai)?.stt
        const wantIgnoreSystem = resolveIgnoreInternalAudio(stt)
        const profile = stt?.inputProfile || "mic"
        // Request Chromium 141+ system-wide loopback echoCancellation="all" when Ignore Laptop Audio is active,
        // falling back cleanly to boolean `true` if a driver rejects `"all"`.
        const echoCancellation: any = wantIgnoreSystem ? (allowSystemAec ? "all" : true) : false
        // Leave WebRTC noiseSuppression off so accented voice formants remain un-smeared
        const noiseSuppression = false
        const audioConstraints: MediaTrackConstraints = {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            echoCancellation,
            noiseSuppression,
            autoGainControl: false,
            channelCount: 1
        }

        for (let attempt = 0; attempt < retries; attempt++) {
            try {
                // Guard against Chromium/WASAPI hanging on loopback echoCancellation="all" (2.5s timeout -> instant fallback to boolean true)
                const stream = await new Promise<MediaStream>((resolve, reject) => {
                    let settled = false
                    const timer =
                        echoCancellation === "all"
                            ? setTimeout(() => {
                                  if (settled) return
                                  settled = true
                                  const err = new Error("echoCancellation='all' timed out")
                                  err.name = "OverconstrainedError"
                                  reject(err)
                              }, 2500)
                            : null
                    navigator.mediaDevices
                        .getUserMedia({ audio: audioConstraints })
                        .then((s) => {
                            if (timer) clearTimeout(timer)
                            if (settled) {
                                s.getTracks().forEach((t) => t.stop())
                                return
                            }
                            settled = true
                            resolve(s)
                        })
                        .catch((e) => {
                            if (timer) clearTimeout(timer)
                            if (settled) return
                            settled = true
                            reject(e)
                        })
                })
                const track = stream.getAudioTracks()[0]
                const settings = (track?.getSettings?.() || {}) as Record<string, any>
                console.info("[STT] Mic track settings:", {
                    deviceId: settings.deviceId,
                    echoCancellation: settings.echoCancellation,
                    noiseSuppression: settings.noiseSuppression,
                    autoGainControl: settings.autoGainControl,
                    sampleRate: settings.sampleRate
                })
                if (!wantIgnoreSystem) this.activeAecMode = "off"
                else if (settings.echoCancellation === "all") this.activeAecMode = "all"
                else if (settings.echoCancellation === true || settings.echoCancellation === "remote-only") this.activeAecMode = "browser"
                else this.activeAecMode = "unknown"
                aiSttStatus.update((s) => ({ ...s, aecMode: this.activeAecMode }))
                return stream
            } catch (err: any) {
                if (err?.name === "NotReadableError" && attempt < retries - 1) {
                    await new Promise((resolve) => setTimeout(resolve, delayMs))
                    continue
                }
                if (err?.name === "OverconstrainedError") {
                    if (wantIgnoreSystem && allowSystemAec) {
                        return this.getMicStream(deviceId, retries, delayMs, false, allowFallback)
                    }
                    if (deviceId && !allowFallback) {
                        return this.getMicStream("", retries, delayMs, allowSystemAec, false)
                    }
                }
                // Busy / locked / unplugged preferred mic failover (tries another working input without overwriting saved preference)
                if (allowFallback && deviceId) {
                    try {
                        const devices = await navigator.mediaDevices.enumerateDevices()
                        const alternates = devices.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== deviceId)
                        for (const alt of alternates.slice(0, 2)) {
                            const altStream = await this.getMicStream(alt.deviceId, 1, delayMs, allowSystemAec, false)
                            if (altStream) {
                                const label = alt.label || "alternate microphone"
                                newToast(`Selected mic busy or unavailable — using ${label} for this session`)
                                addAiActivityLog("warn", "stt", `Mic failover -> ${label}`)
                                return altStream
                            }
                        }
                    } catch {}
                    const anyDefault = await this.getMicStream("", 1, delayMs, allowSystemAec, false)
                    if (anyDefault) return anyDefault
                }
                if (err?.name === "NotReadableError") {
                    sendMain(Main.ACCESS_MICROPHONE_PERMISSION)
                    return null
                }
                console.error("Error accessing microphone:", err)
                return null
            }
        }
        return null
    }

    static async captureAudioContext(stream: MediaStream | null, systemStream: MediaStream | null = null, operationId?: number): Promise<AudioContext | null> {
        try {
            const sttCfg = resolveSttOptions()
            const ac = new AudioContext()
            this.ac = ac
            const nudge = () => {
                if (!this.isPaused && this.ac === ac && ac.state !== "closed" && ac.state !== "running") {
                    ac.resume().catch(() => {})
                }
            }
            ac.onstatechange = nudge
            nudge()

            const mixerGain = ac.createGain()
            mixerGain.gain.value = 1.0

            const initialGainDb = get(ai)?.stt?.micGainDb ?? 0
            const micGain = ac.createGain()
            micGain.gain.value = dbToLinearGain(initialGainDb)
            this.micGainNode = micGain

            if (stream) {
                const sourceNode = ac.createMediaStreamSource(stream)
                this.sourceNode = sourceNode
                sourceNode.connect(micGain)
                micGain.connect(mixerGain)
            }
            if (systemStream) {
                const sysNode = ac.createMediaStreamSource(systemStream)
                this.systemSourceNode = sysNode
                sysNode.connect(mixerGain)
            }

            const headNode: AudioNode = mixerGain

            // Initialize @ricky0123/vad-web Silero v5 on clean audio destination (zero duplicate mic capture!)
            const vadDest = ac.createMediaStreamDestination()
            this.vadDestNode = vadDest
            headNode.connect(vadDest)

            const vadSens = Math.min(0.45, sttCfg.vadSensitivity ?? 0.36)
            this.sileroSpeechActive = false
            this.sileroVadAlive = false
            this.lastVadSpeechAt = 0
            SttTelemetry.recordVadState(false, false)

            // Pre-create zero-gain terminator early so Silero Worklet is pulled by destination cleanly
            const silentGain = ac.createGain()
            silentGain.gain.value = 0
            silentGain.connect(ac.destination)
            this.silentGainNode = silentGain

            const activeVariant = resolveSttVariant()
            // Every local engine (TinyASR, Spark, Peel, Parakeet, Cohere) already runs its own native Rust/worker VAD/segmenter.
            // Skip loading ONNX Runtime Web WASM (MicVAD) inside Electron Renderer for local engines to save 250–600 MB RAM & CPU!
            const hasNativeWorkerVad = !CLOUD_VARIANTS.has(activeVariant)

            if (!hasNativeWorkerVad) {
                try {
                    const vadBase = new URL("./assets/stt-runtime/vad/", window.location.href).href
                    const ortBase = new URL("./assets/stt-runtime/ort/", window.location.href).href
                    const vad = await MicVAD.new({
                        model: "v5", // Explicitly override DEFAULT_MODEL="legacy"
                        audioContext: ac,
                        getStream: async () => vadDest.stream,
                        pauseStream: async () => {},
                        resumeStream: async () => vadDest.stream,
                        positiveSpeechThreshold: vadSens,
                        negativeSpeechThreshold: Math.max(0.15, vadSens - 0.14),
                        redemptionMs: 360,
                        preSpeechPadMs: 320,
                        minSpeechMs: 60,
                        baseAssetPath: vadBase,
                        onnxWASMBasePath: ortBase,
                        ortConfig: (ort: any) => {
                            if (ort?.env?.wasm) {
                                ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? 2 : 1
                            }
                        },
                        onFrameProcessed: (probs) => {
                            this.sileroVadAlive = true
                            const isSpeech = probs.isSpeech >= vadSens
                            if (isSpeech) {
                                this.sileroSpeechActive = true
                                this.lastVadSpeechAt = performance.now()
                                SttTelemetry.recordVadState(true, true)
                                if (get(vadState) !== "speaking" && !this.isPaused) vadState.set("speaking")
                            } else if (this.sileroSpeechActive && performance.now() - this.lastVadSpeechAt > 520) {
                                this.sileroSpeechActive = false
                                SttTelemetry.recordVadState(false, true)
                                if (get(vadState) !== "listening" && !this.isPaused) vadState.set("listening")
                            } else if (!this.sileroSpeechActive) {
                                SttTelemetry.recordVadState(false, true)
                            }
                        }
                    })
                    if ((operationId && operationId !== this.sessionToken) || this.ac !== ac) {
                        await vad.destroy().catch(() => {})
                        ac.close().catch(() => {})
                        return null
                    }
                    // Ensure Chromium pulls MicVAD's AudioWorkletNode via silentGain
                    try {
                        ;(vad as any)._vadNode?.connect(silentGain)
                    } catch {}
                    this.sileroVad = vad
                    await vad.start()
                } catch (err) {
                    console.warn("[STT] Silero VAD v5 unavailable, using RMS floor fallback:", err)
                }
            }

            // Initialize Scene Classifier (only fetch YAMNet when installed locally; zero 404 spam)
            const wantYamnet = sttCfg.worshipMode !== "off" && sttCfg.worshipMode !== "dsp"
            if (wantYamnet) {
                void requestMain(Main.AI_GET_STATUS, { engineId: "yamnet-scene" }).then((st) => {
                    if (st?.["yamnet-scene"]?.ready && this.ac === ac) {
                        void this.sceneHost.warmup(true)
                    }
                })
            }

            // Initialize Optional Pastor Voice Lock if enabled
            const aiCfg = get(ai)
            if (aiCfg.stt?.voiceLockEnabled) {
                void PastorVoiceLock.ensureLoaded()
            }

            await ac.audioWorklet.addModule("./assets/stt-processor.js")
            if ((operationId && operationId !== this.sessionToken) || this.ac !== ac || ac.state === "closed") {
                ac.close().catch(() => {})
                return null
            }

            const captureNode = new AudioWorkletNode(ac, "stt-processor")
            this.captureNode = captureNode
            const ignoreBleed = resolveIgnoreInternalAudio(sttCfg)
            captureNode.port.postMessage({
                pulpitGain: sttCfg.inputProfile !== "soundboard",
                gainMax: sttCfg.inputProfile === "room" ? (ignoreBleed ? 1.75 : 3.5) : 2.0,
                gainFloor: ignoreBleed ? 0.012 : 0.008
            })

            captureNode.port.onmessage = (e) => {
                if (this.isPaused) return
                const { buffer, f32, level, rms } = e.data || {}

                if (f32 instanceof Float32Array) {
                    if (this.enrollingBuffers) {
                        this.enrollingBuffers.push(new Float32Array(f32))
                    }

                    // 1. Acoustic Scene & YAMNet Evaluation
                    const worshipLocked = this.evaluateAcousticScene(f32)

                    // 2. Pastor Voice Lock verification (optional toggle; throttled to 2.5s so ONNX WASM never taxes UI/audio)
                    const curAi = get(ai)
                    if (curAi.stt?.voiceLockEnabled && PastorVoiceLock.hasEnrollment()) {
                        PastorVoiceLock.pushAudio(f32)
                        const now = performance.now()
                        if (now - this.lastVoiceCheckAt >= 2500 && (this.sileroSpeechActive || (rms || 0) > 0.012)) {
                            this.lastVoiceCheckAt = now
                            void PastorVoiceLock.checkCurrentWindow(curAi.stt?.voiceLockThreshold ?? 0.42).then((res) => {
                                this.voiceLockRejecting = !res.matched
                                aiSceneMeta.update((m) => ({ ...m, speakerMatch: Math.round(res.similarity * 100) }))
                            })
                        }
                    } else {
                        this.voiceLockRejecting = false
                    }

                    // 3. Zero-Wait Streaming Gate + Non-Blocking Silero Soft-Close:
                    //    - TinyASR runs its own compiled Rust Silero VAD + neural End-of-Turn head (needs continuous silence frames to commit & trim at 0.48s/3.0s).
                    //    - Other local models (Sherpa / tstt) keep 320ms pre-roll + 3.0s hangover and flush cleanly on gate close.
                    //    - Cloud WebSockets sleep faster (1.1s hangover + flush) to avoid burning metered audio during silent gaps.
                    const variantNow = resolveSttVariant()
                    const isTinyAsr = TINYASR_VARIANTS.has(variantNow)
                    const isCloudEngine = CLOUD_VARIANTS.has(variantNow)
                    const hasVadGate = Boolean(this.sileroVad && this.sileroVadAlive)
                    const nowMs = performance.now()
                    const holdMs = isCloudEngine ? 1100 : 3000
                    const maxPreRollFrames = 16 // 320ms @ 20ms packets so quiet sentence openings after pauses are never clipped
                    const isActiveSpeech = hasVadGate
                        ? this.sileroSpeechActive || (typeof rms === "number" && rms > 0.0028)
                        : typeof rms === "number"
                          ? rms > 0.0028
                          : true
                    if (isActiveSpeech) {
                        this.lastLocalWakeAt = nowMs
                        if (!hasVadGate) this.lastVadSpeechAt = nowMs
                    }
                    const speechOpen = isTinyAsr || isActiveSpeech || (this.lastLocalWakeAt > 0 && nowMs - this.lastLocalWakeAt <= holdMs)

                    if (worshipLocked || this.voiceLockRejecting) {
                        this.flushIpcPcmQueue()
                        if (this.wasSpeechGateOpen) sendMain(Main.AI_LISTEN_FLUSH, { token: this.sessionToken })
                        this.vadPreRollQueue = []
                        this.wasSpeechGateOpen = false
                    } else if (buffer) {
                        if (!speechOpen) {
                            this.flushIpcPcmQueue()
                            if (this.wasSpeechGateOpen) {
                                this.wasSpeechGateOpen = false
                                sendMain(Main.AI_LISTEN_FLUSH, { token: this.sessionToken })
                            }
                            this.vadPreRollQueue.push({ buffer, isSpeech: false })
                            if (this.vadPreRollQueue.length > maxPreRollFrames) this.vadPreRollQueue.shift()
                        } else {
                            this.wasSpeechGateOpen = true
                            while (this.vadPreRollQueue.length > 0) {
                                const pre = this.vadPreRollQueue.shift()!
                                SttTelemetry.recordMicAudioFrame(true)
                                this.enqueueIpcPcm(pre.buffer, isCloudEngine)
                            }
                            SttTelemetry.recordMicAudioFrame(isActiveSpeech)
                            this.enqueueIpcPcm(buffer, isCloudEngine)
                        }
                    }
                }

                if (typeof level === "number") {
                    this.emitAudioLevel(level)
                }
            }

            // Connect capture node through pre-created zero-gain GainNode so PA output never gets mic feedback
            headNode.connect(captureNode)
            captureNode.connect(silentGain)

            return ac
        } catch (err) {
            console.error("Failed to capture audio context:", err)
            this.stopCapture()
            return null
        }
    }

    private static evaluateAcousticScene(f32: Float32Array): boolean {
        const curAi = get(ai)
        const worshipOn = curAi.stt?.worshipGate !== false && curAi.stt?.worshipMode !== "off"
        const crowdOn = curAi.stt?.crowdReactionFilter !== false
        const prayerOn = curAi.stt?.prayerModeDetection !== false
        if (!worshipOn && !crowdOn && !prayerOn) return false

        const useYamnet = curAi.stt?.worshipMode !== "dsp" && curAi.stt?.worshipMode !== "off"
        if (useYamnet) this.sceneHost.pushSamples(f32, true)
        // Throttle FFT + pitch autocorrelation to ~2.5 Hz (every 400ms) so Electron renderer UI & audio capture stay zero-stutter
        const nowPerf = performance.now()
        if (nowPerf - this.lastSceneEvalAt < 400) {
            return worshipOn && this.lastSceneWorshipLocked
        }
        this.lastSceneEvalAt = nowPerf
        const sceneEval = this.sceneHost.evaluate(f32, {
            worshipEnabled: worshipOn,
            crowdFilterEnabled: crowdOn,
            prayerDetectionEnabled: prayerOn
        })

        const prevScene = get(aiScene)
        if (prevScene !== sceneEval.scene) {
            aiScene.set(sceneEval.scene)
            aiSceneMeta.update((m) => ({
                ...m,
                subLabel: sceneEval.subLabel,
                crowdCount: sceneEval.scene === "crowd_reaction" ? (m.crowdCount || 0) + 1 : m.crowdCount || 0,
                changedAt: Date.now()
            }))
            sendMain(Main.AI_SCENE_UPDATE, { scene: sceneEval.scene, subLabel: sceneEval.subLabel })

            const now = Date.now()
            if (now - this.lastSceneLogAt > 2000) {
                this.lastSceneLogAt = now
                if (sceneEval.scene === "worship") addAiActivityLog("info", "stt", `Scene -> ${sceneEval.subLabel || "Worship / Song"}`)
                else if (sceneEval.scene === "prayer") addAiActivityLog("info", "stt", `Scene -> ${sceneEval.subLabel || "Prayer Mode"}`)
                else if (sceneEval.scene === "crowd_reaction") addAiActivityLog("info", "stt", `Scene -> ${sceneEval.subLabel || "Congregation Reaction"}`)
                else if (prevScene !== "speech") addAiActivityLog("info", "stt", "Scene -> Sermon Speech")
            }
        }

        this.lastSceneWorshipLocked = worshipOn && sceneEval.scene === "worship"
        return this.lastSceneWorshipLocked
    }

    static onAudioLevel(callback: AudioLevelCallback): () => void {
        this.listeners.add(callback)
        return () => this.listeners.delete(callback)
    }

    private static emitAudioLevel(level: number) {
        const value = level < 0.015 ? 0 : level
        const now = performance.now()
        if (value === 0 && this.lastUiAudioLevel === 0) return
        if (now - this.lastUiLevelEmitAt < 100 && Math.abs(value - this.lastUiAudioLevel) < 0.1) return
        this.lastUiLevelEmitAt = now
        this.lastUiAudioLevel = value
        audioLevelStore.set(value)
        this.listeners.forEach((fn) => fn(value))
    }

    static async getAudioLoopback(): Promise<{ rawPcm16?: Uint8Array; cleanPcm16?: Uint8Array; sampleRate: number; durationMs?: number; health?: AudioHealthMetrics }> {
        if (this.earshotSession) {
            return {
                ...this.earshotHealth.exportLoopback(),
                health: this.earshotHealth.getMetrics("off", true)
            }
        }
        return await requestMain(Main.AI_AUDIO_LOOPBACK)
    }

    static stopCapture() {
        if (this.sileroVad) {
            const vad = this.sileroVad
            this.sileroVad = null
            void vad.destroy().catch(() => {})
        }
        ;[this.sourceNode, this.micGainNode, this.systemSourceNode, this.vadDestNode, this.captureNode, this.silentGainNode].forEach((node) => {
            try {
                node?.disconnect()
            } catch {}
        })
        this.sourceNode = this.micGainNode = this.systemSourceNode = this.vadDestNode = this.captureNode = this.silentGainNode = null
        this.lastSentAt = 0
        this.lastLocalWakeAt = 0
        this.sileroSpeechActive = false
        this.sileroVadAlive = false
        this.activeAecMode = "unknown"
        this.vadPreRollQueue = []
        this.ipcPcmQueue = []
        this.ipcPcmBytes = 0
        this.voiceLockRejecting = false

        if (this.stream) {
            this.stream.getTracks().forEach((track) => {
                track.enabled = false
                track.stop()
            })
            this.stream = null
        }

        if (this.systemStream) {
            this.systemStream.getTracks().forEach((track) => {
                track.enabled = false
                track.stop()
            })
            this.systemStream = null
        }

        if (this.ac) {
            const ac = this.ac
            this.ac = null
            if (ac.state !== "closed") {
                ac.close().catch(() => {})
            }
        }
    }
}

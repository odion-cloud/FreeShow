import fs from "fs"
import os from "os"
import path from "path"
import { pathToFileURL } from "url"
import { Worker } from "worker_threads"
import type { AudioHealthMetrics, DenoiserMode, SttInputProfile, SttTranscriptStyle } from "../../../../types/ai/AiSettings"
import { AudioEnhancerHost } from "../denoiserHost"
import type { DriverCallbacks, SttScene, TranscriptionDriver } from "../sttHelper"
import { filterForeignHallucinations, findRepeatedTail, hasScriptureOrNavCue, int16ToFloat32, isMusicAnnotation, normalizeQuietAudio, SAMPLE_RATE } from "../sttHelper"
import { decapitalizeContinuation, EarshotLiveSegmenter, endsSentence, frameRms, RollingAudioContext, shedStaleQueueItems, stripLeftContext, type LiveSegment } from "./EarshotLiveSegmenter"

export type TsttWorkerRequest =
    | {
          type: "start"
          language?: string
          transcriptStyle?: SttTranscriptStyle
          inputProfile?: SttInputProfile
          ignoreInternalAudio?: boolean
          denoiserMode?: DenoiserMode
          denoiserModelPath?: string
          modelDir: string
          tsttRuntimeDir: string
          worshipGate?: boolean
      }
    | { type: "audio"; data: Uint8Array; sentAt?: number }
    | { type: "flush" }
    | { type: "get_loopback"; reqId: number }
    | { type: "reset" }
    | { type: "stop" }

export type TsttWorkerResponse =
    | { type: "ready" }
    | { type: "segment"; segment: { text: string; startMs: number; endMs: number; utteranceEnd?: boolean; music?: boolean; language?: string; glue?: boolean; lowRms?: boolean } }
    | { type: "interim"; text: string }
    | { type: "vad"; vadState: "listening" | "speaking" | "processing" }
    | { type: "scene"; scene: SttScene }
    | { type: "audio_health"; health: AudioHealthMetrics }
    | { type: "loopback"; reqId: number; payload: { rawPcm16: Uint8Array; cleanPcm16: Uint8Array; sampleRate: number; durationMs: number; health?: AudioHealthMetrics } }
    | { type: "error"; message: string }
    | { type: "stopped" }
    | { type: "alive" }

type TsttOptions = DriverCallbacks & {
    language?: string
    transcriptStyle?: SttTranscriptStyle
    inputProfile?: SttInputProfile
    ignoreInternalAudio?: boolean
    denoiserMode?: DenoiserMode
    denoiserModelPath?: string
    modelDir: string
    tsttRuntimeDir: string
    worshipGate?: boolean
}

interface SegmentJob extends LiveSegment {
    partial: string
    enqueuedAt?: number
}

const FAST_PARTIAL_EVERY_SAMPLES = Math.round(0.14 * SAMPLE_RATE) // snappy streaming update for lightweight TDT/CTC
const COHERE_Q4_PARTIAL_EVERY_SAMPLES = Math.round(1.45 * SAMPLE_RATE)
const COHERE_Q8_PARTIAL_EVERY_SAMPLES = Math.round(1.55 * SAMPLE_RATE)
const FAST_PARTIAL_DUTY = 0.72
const COHERE_Q4_PARTIAL_DUTY = 0.22
const COHERE_Q8_PARTIAL_DUTY = 0.18 // Keep CPU cool & zero backlog on multi-hour sermons
const MIN_DECODE_SAMPLES = Math.round(0.24 * SAMPLE_RATE)
const COHERE_Q4_MAX_SEGMENT_SAMPLES = Math.round(7.5 * SAMPLE_RATE)
const COHERE_Q8_MAX_SEGMENT_SAMPLES = Math.round(6.0 * SAMPLE_RATE)
const MAX_QUEUED_BACKLOG_SAMPLES = Math.round(8.0 * SAMPLE_RATE)
const MAX_COHERE_CONTEXT_INPUT_SAMPLES = Math.round(4.5 * SAMPLE_RATE)

// Bypass TypeScript's CommonJS transpilation of dynamic import() for .mjs ESM runtime helpers.
const importEsm = new Function("u", "return import(u)") as (url: string) => Promise<any>

export class TsttDriver implements TranscriptionDriver {
    private options: TsttOptions
    private engine: any = null
    private segmenter = new EarshotLiveSegmenter()
    private rollingCtx = new RollingAudioContext(1.6, 8, 1)
    private enhancer: AudioEnhancerHost
    private nodeWorkers: Worker[] = []

    private jobs: SegmentJob[] = []
    private timer: NodeJS.Timeout | null = null
    private stopped = false
    private stopping = false
    private lastVadState: "listening" | "speaking" | "processing" = "listening"
    private lastVersion = -1
    private openPartial = ""
    private nextPartialAtSample = 0
    private nextPartialAtMs = 0
    private isCohere = false
    private isCohereQ8 = false
    private continuing = false
    private ewmaRtf = 0.32
    private activeLang = "en"
    private idleSilenceCount = 0
    private lastPartialCache: { startSample: number; speechFrames: number; text: string } | null = null

    constructor(options: TsttOptions) {
        this.options = options
        this.enhancer = new AudioEnhancerHost({
            mode: options.denoiserMode,
            modelPath: options.denoiserModelPath,
            inputProfile: options.inputProfile,
            onHealth: options.onAudioHealth
        })
    }

    async start(): Promise<void> {
        if (this.stopped) throw new Error("TsttDriver already stopped")

        const { modelDir, tsttRuntimeDir } = this.options
        if (!modelDir || !fs.existsSync(modelDir)) throw new Error("Selected tstt model directory is missing")

        const modelFile = fs
            .readdirSync(modelDir)
            .filter((f) => f.endsWith(".tstt"))
            .sort((a, b) => (a.includes("cohere") ? -1 : b.includes("cohere") ? 1 : 0))[0]
        if (!modelFile) throw new Error("No .tstt model file found")

        const modelPath = path.join(modelDir, modelFile)
        const isCohere = modelFile.toLowerCase().includes("cohere")
        const isCohereQ8 = isCohere && modelFile.toLowerCase().includes("q8")
        this.isCohere = isCohere
        this.isCohereQ8 = isCohereQ8
        if (isCohere) {
            this.segmenter = new EarshotLiveSegmenter({
                maxSegmentSamples: isCohereQ8 ? COHERE_Q8_MAX_SEGMENT_SAMPLES : COHERE_Q4_MAX_SEGMENT_SAMPLES,
                endSilenceFrames: 20, // 0.60 s silence keeps clauses intact and stops Cohere multilingual drift
                splitSearchStart: Math.round(2.0 * SAMPLE_RATE),
                splitSearchEnd: Math.round(0.45 * SAMPLE_RATE)
            })
        }

        const wasmMod = await importEsm(pathToFileURL(path.join(tsttRuntimeDir, "tstt-wasm.mjs")).href)

        // Upstream tstt-wasm.mjs notes Relaxed SIMD is ~5% slower on x86_64 V8 in Node, so prefer simd128 on x64
        const detectedVariant = wasmMod.pickVariant?.() || "simd128"
        const simdVariant = process.arch === "x64" ? "simd128" : detectedVariant
        const preferredWasm = isCohere ? `tstt-lib-cohere-${simdVariant}-mt.wasm` : `tstt-lib-${simdVariant}-mt.wasm`
        const fallbackWasm = isCohere ? `tstt-lib-cohere-${detectedVariant}-mt.wasm` : `tstt-lib-${detectedVariant}-mt.wasm`
        const wasmPath = fs.existsSync(path.join(tsttRuntimeDir, preferredWasm))
            ? path.join(tsttRuntimeDir, preferredWasm)
            : path.join(tsttRuntimeDir, fallbackWasm)
        if (!fs.existsSync(wasmPath)) throw new Error(`Missing tstt WASM runtime: ${preferredWasm}`)

        // Upstream tstt recommends capping threads at 4 (cores - 1) to avoid pthread contention on hybrid laptops
        const threads = Math.min(4, Math.max(1, os.cpus().length - 1))
        const threadScriptPath = path.join(tsttRuntimeDir, "tstt-thread.mjs")
        const newWorker = () => {
            const w = new Worker(threadScriptPath)
            this.nodeWorkers.push(w)
            const wrapper = {
                onmessage: null as ((e: { data: any }) => void) | null,
                onerror: null as ((e: { message: string }) => void) | null,
                postMessage: (m: any) => w.postMessage(m),
                terminate: () => w.terminate()
            }
            w.on("message", (data) => wrapper.onmessage?.({ data }))
            w.on("error", (e) => wrapper.onerror?.({ message: String(e?.message || e) }))
            return wrapper
        }

        const wasmBytes = fs.readFileSync(wasmPath)
        this.engine = await wasmMod.TsttWasm.create(wasmBytes, {
            threads,
            newWorker,
            log: (line: string) => console.info("[tstt]", line)
        })

        const modelBytes = fs.readFileSync(modelPath)
        await this.engine.loadAsync(modelBytes)

        const rawLang = (this.options.language || "en").trim().toLowerCase()
        const normLang = !rawLang || rawLang === "auto" ? "en" : rawLang.split(/[-_]/)[0] || "en"
        this.activeLang = normLang
        if (this.engine.cohere) {
            try {
                this.engine.setLanguage(normLang)
            } catch (err) {
                console.warn("[tstt] setLanguage warning:", err)
            }
            try {
                const style = this.options.transcriptStyle === "verbatim" ? "verbatim" : "clean"
                this.engine.setMode(style)
            } catch (err) {
                console.warn("[tstt] setMode warning:", err)
            }
        }

        this.options.onScene?.("speech")
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.stopping || !this.engine) return

        const raw = int16ToFloat32(buffer)
        if (!raw.length) return

        const clean = this.enhancer.process(raw)
        if (clean.length) this.feedPcm(clean)
    }

    flush(): void {
        if (this.stopped || this.stopping || !this.engine) return
        const tail = this.enhancer.flush()
        if (tail.length) {
            for (const seg of this.segmenter.feed(tail)) {
                this.jobs.push({ ...seg, partial: this.openPartial })
                this.openPartial = ""
                this.lastVersion = -1
            }
        }
        const openSeg = this.segmenter.flush()
        if (openSeg) {
            this.jobs.push({ ...openSeg, partial: this.openPartial })
            this.openPartial = ""
            this.lastVersion = -1
        }
        if (this.jobs.length > 0) this.pump(0)
    }

    getLoopback() {
        return this.enhancer.exportLoopback()
    }

    private feedPcm(samples: Float32Array) {
        const clean = new Float32Array(samples.length)
        for (let i = 0; i < samples.length; i++) {
            const v = samples[i]
            clean[i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0
        }

        const finished = this.segmenter.feed(clean)
        for (const seg of finished) {
            this.jobs.push({ ...seg, partial: this.openPartial, enqueuedAt: Date.now() })
            this.openPartial = ""
            this.lastVersion = -1
        }

        if (this.segmenter.isSpeaking() && !this.jobs.length) {
            this.setVadState("speaking")
        }

        this.pump(0)
    }

    private pump(delayMs: number) {
        if (this.timer || this.stopped) return
        this.timer = setTimeout(() => {
            this.timer = null
            this.step()
        }, delayMs)
    }

    private decodeAudio(audio: Float32Array, startSample = 0, useContext = false): { text: string; ms: number; rms: number } {
        const rms = frameRms(audio)
        // AudioEnhancerHost runs denoiser + OA + speech-only AGC upstream; only apply gentle RMS lift if denoiser bypassed completely
        const prepared =
            this.enhancer.getMode() === "off" && this.options.inputProfile !== "soundboard" && rms < 0.014
                ? normalizeQuietAudio(audio, 0.055, 0.008, 1.8)
                : audio

        const canUseLeftCtx =
            useContext &&
            this.isCohere &&
            !this.jobs.length &&
            prepared.length < MAX_COHERE_CONTEXT_INPUT_SAMPLES &&
            this.ewmaRtf < 0.55
        const ctx = canUseLeftCtx ? this.rollingCtx.buildMerged(prepared, startSample) : { audio: prepared, prefixWordCount: 0, prefixNormWords: [] }

        const t0 = performance.now()
        const rawDecoded = String(this.engine.transcribe(ctx.audio) || "").trim()
        const ms = performance.now() - t0
        const audioSec = Math.max(0.25, prepared.length / SAMPLE_RATE)
        this.ewmaRtf = 0.7 * this.ewmaRtf + 0.3 * (ms / 1000 / audioSec)

        let text = ctx.prefixWordCount ? stripLeftContext(rawDecoded, ctx.prefixWordCount, ctx.prefixNormWords) : rawDecoded
        const repIdx = findRepeatedTail(text)
        if (repIdx >= 0) text = text.slice(0, repIdx).trim()

        return { text, ms, rms }
    }

    private emitTentative() {
        const combined = [...this.jobs.map((j) => j.partial), this.openPartial].filter(Boolean).join(" ").trim()
        const guarded = combined ? filterForeignHallucinations(combined, this.activeLang, true, { isInterim: true }) : ""
        this.options.onInterim?.(guarded)
    }

    private emitSegment(seg: SegmentJob) {
        if (seg.audio.length < MIN_DECODE_SAMPLES || !this.engine) return
        // If trailing silence ended a natural phrase with no additional speech frames beyond the latest partial, reuse that decode at 0ms cost.
        const cacheHit =
            !seg.forced &&
            this.lastPartialCache &&
            seg.speechFrames !== undefined &&
            seg.startSample === this.lastPartialCache.startSample &&
            seg.speechFrames === this.lastPartialCache.speechFrames &&
            this.lastPartialCache.text
                ? this.lastPartialCache.text
                : null
        this.lastPartialCache = null

        let text = cacheHit ?? this.decodeAudio(seg.audio, seg.startSample, true).text
        if (!text) return

        const rms = frameRms(seg.audio)
        const durationMs = Math.round((seg.audio.length / SAMPLE_RATE) * 1000)
        const lowRms = rms < 0.015
        text = filterForeignHallucinations(text, this.activeLang, true, { durationMs, lowRms })
        if (!text) return

        const music = this.options.worshipGate !== false && isMusicAnnotation(text)
        if (!music && this.continuing) {
            text = decapitalizeContinuation(text)
        }
        this.continuing = !music && seg.forced && !endsSentence(text)
        if (!music && this.isCohere) {
            this.rollingCtx.push(seg.audio, text, seg.endSample)
        }

        this.options.onSegment({
            text,
            startMs: Math.round((seg.startSample / SAMPLE_RATE) * 1000),
            endMs: Math.round((seg.endSample / SAMPLE_RATE) * 1000),
            utteranceEnd: !seg.forced,
            music,
            lowRms,
            language: this.activeLang
        })
    }

    private step() {
        if (this.stopped || !this.engine) return

        try {
            if (this.jobs.length > 0) {
                // Scripture-first live-head shedding: never coalesce 7.5s megablocks or trail >2.6s behind live speech
                const { promoted, droppedCount } = shedStaleQueueItems(this.jobs, MAX_QUEUED_BACKLOG_SAMPLES, hasScriptureOrNavCue)
                for (const p of promoted) {
                    const text = filterForeignHallucinations(p.partial || "", this.activeLang, true, { durationMs: Math.round((p.audio.length / SAMPLE_RATE) * 1000) })
                    if (text) {
                        const music = this.options.worshipGate !== false && isMusicAnnotation(text)
                        this.options.onSegment({
                            text,
                            startMs: Math.round((p.startSample / SAMPLE_RATE) * 1000),
                            endMs: Math.round((p.endSample / SAMPLE_RATE) * 1000),
                            utteranceEnd: !p.forced,
                            music,
                            language: this.activeLang
                        })
                    }
                }
                if (droppedCount > 0) {
                    this.rollingCtx.clear()
                    this.continuing = false
                }
                const job = this.jobs.shift()!
                if (job.audio.length >= MIN_DECODE_SAMPLES) {
                    this.setVadState("processing")
                    this.emitSegment(job)
                }

                // Preserve remaining queued partials / active open partial so live captions never flash blank
                this.emitTentative()

                if (this.jobs.length > 0) {
                    this.pump(0)
                } else if (!this.stopping) {
                    this.setVadState(this.segmenter.isSpeaking() ? "speaking" : "listening")
                }
                return
            }

            if (this.stopping) return

            if (this.segmenter.isSpeaking() && this.segmenter.version !== this.lastVersion) {
                this.idleSilenceCount = 0
                const samplesShort = this.nextPartialAtSample - this.segmenter.totalSamples
                const msShort = this.nextPartialAtMs - performance.now()
                if (samplesShort > 0 || msShort > 0) {
                    const sampleWaitMs = samplesShort > 0 ? Math.ceil((samplesShort / SAMPLE_RATE) * 1000) : 0
                    this.pump(Math.max(50, sampleWaitMs, Math.ceil(msShort)))
                    return
                }

                this.lastVersion = this.segmenter.version
                const partialAudio = this.segmenter.currentAudio()
                const partialSpeechFrames = this.segmenter.currentSpeechFrames()
                // Thermal/PL1 zero-lag guard: skip partial re-decodes for BOTH Cohere Q4 & Q8 whenever sustained RTF > 0.42 so multi-hour sermons never fall behind
                const skipHeavyPartial =
                    (this.isCohere && this.ewmaRtf > 0.42) ||
                    (this.isCohereQ8 && this.ewmaRtf > 0.36 && Boolean(partialAudio && partialAudio.length > 2.2 * SAMPLE_RATE))
                if (!skipHeavyPartial && partialAudio && partialAudio.length >= MIN_DECODE_SAMPLES) {
                    const partialStartSample = Math.max(0, this.segmenter.totalSamples - partialAudio.length)
                    // Run partials without prepending rolling context to avoid 2x encoder work while preaching nonstop
                    const { text, ms } = this.decodeAudio(partialAudio, partialStartSample, false)
                    const partialEverySamples = this.isCohereQ8
                        ? COHERE_Q8_PARTIAL_EVERY_SAMPLES
                        : this.isCohere
                          ? COHERE_Q4_PARTIAL_EVERY_SAMPLES
                          : FAST_PARTIAL_EVERY_SAMPLES
                    const partialDuty = this.isCohereQ8 ? COHERE_Q8_PARTIAL_DUTY : this.isCohere ? COHERE_Q4_PARTIAL_DUTY : FAST_PARTIAL_DUTY
                    const dutyWaitMs = Math.min(1100, (ms * (1 - partialDuty)) / partialDuty)
                    const dutyGapSamples = Math.round((dutyWaitMs / 1000) * SAMPLE_RATE)
                    const minMs = this.isCohereQ8 ? 420 : this.isCohere ? 320 : 120
                    this.nextPartialAtSample = this.segmenter.totalSamples + Math.max(partialEverySamples, dutyGapSamples)
                    this.nextPartialAtMs = performance.now() + Math.max(minMs, dutyWaitMs)

                    const suppressed = this.options.worshipGate !== false && isMusicAnnotation(text)
                    if (!suppressed) {
                        const formatted = this.continuing && text ? decapitalizeContinuation(text) : text
                        this.openPartial = formatted
                        if (text) {
                            this.lastPartialCache = { startSample: partialStartSample, speechFrames: partialSpeechFrames, text }
                        }
                        this.emitTentative()
                    }
                }
            } else if (!this.segmenter.isSpeaking()) {
                this.idleSilenceCount++
                if (this.idleSilenceCount === 20) {
                    this.rollingCtx.clear()
                    this.segmenter.softResetNoiseFloor()
                }
                if (this.openPartial) {
                    this.openPartial = ""
                    this.emitTentative()
                }
                this.setVadState("listening")
            }
        } catch (err) {
            this.options.onError(String((err as Error)?.message || err))
        }
    }

    async stop(): Promise<void> {
        if (this.stopped) return
        this.stopping = true
        this.stopped = true
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }

        // Discard pending jobs on stop instead of emitting delayed stale transcripts
        this.jobs = []
        this.openPartial = ""
        this.lastPartialCache = null
        try {
            this.segmenter.flush()
            this.options.onInterim?.("")
        } catch {}

        try {
            this.engine?.destroy?.()
        } catch {}
        for (const w of this.nodeWorkers) {
            try {
                void w.terminate()
            } catch {}
        }
        this.nodeWorkers = []
        this.engine = null
        this.jobs = []
    }

    resetBuffers(): void {
        if (this.stopped) return
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
        this.jobs = []
        this.openPartial = ""
        this.lastPartialCache = null
        this.continuing = false
        this.lastVersion = -1
        this.nextPartialAtSample = 0
        this.nextPartialAtMs = 0
        try {
            this.enhancer.reset()
            this.rollingCtx.clear()
            this.segmenter.flush()
            this.options.onInterim?.("")
            this.setVadState("listening")
        } catch {}
    }

    private setVadState(next: "listening" | "speaking" | "processing") {
        if (this.lastVadState === next) return
        this.lastVadState = next
        this.options.onVadState?.(next)
    }
}

// IPC Utility Process Worker Entrypoint
const parentPort = (process as any).parentPort
if (parentPort) {
    let driver: TsttDriver | null = null
    const post = (msg: TsttWorkerResponse) => parentPort.postMessage(msg)

    setInterval(() => post({ type: "alive" }), 5000).unref?.()

    parentPort.on("message", async ({ data }: { data: TsttWorkerRequest }) => {
        try {
            if (data.type === "start") {
                driver = new TsttDriver({
                    language: data.language,
                    transcriptStyle: data.transcriptStyle,
                    inputProfile: data.inputProfile,
                    ignoreInternalAudio: data.ignoreInternalAudio,
                    denoiserMode: data.denoiserMode,
                    denoiserModelPath: data.denoiserModelPath,
                    modelDir: data.modelDir,
                    tsttRuntimeDir: data.tsttRuntimeDir,
                    worshipGate: data.worshipGate,
                    onSegment: (segment) => post({ type: "segment", segment }),
                    onInterim: (text) => post({ type: "interim", text }),
                    onVadState: (vadState) => post({ type: "vad", vadState }),
                    onScene: (scene) => post({ type: "scene", scene }),
                    onAudioHealth: (health) => post({ type: "audio_health", health }),
                    onError: (message) => post({ type: "error", message })
                })
                await driver.start()
                post({ type: "ready" })
            } else if (data.type === "audio") {
                // Live-head IPC staleness guard: drop stale IPC backlog (>2.2s old) so CPU throttle never transcribes past words
                if (data.sentAt && Date.now() - data.sentAt > 2200) {
                    driver?.resetBuffers()
                } else {
                    driver?.pushAudio(data.data)
                }
            } else if (data.type === "flush") {
                driver?.flush()
            } else if (data.type === "get_loopback") {
                const payload = driver?.getLoopback() || { rawPcm16: new Uint8Array(0), cleanPcm16: new Uint8Array(0), sampleRate: SAMPLE_RATE, durationMs: 0 }
                post({ type: "loopback", reqId: data.reqId, payload })
            } else if (data.type === "reset") {
                driver?.resetBuffers()
            } else if (data.type === "stop") {
                await driver?.stop()
                driver = null
                post({ type: "stopped" })
            }
        } catch (err) {
            post({ type: "error", message: String((err as Error)?.message || err) })
        }
    })
}

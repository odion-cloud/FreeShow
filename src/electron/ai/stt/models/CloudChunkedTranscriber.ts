import type { SttEngineOptions } from "../../../../types/ai/AiSettings"
import { buildPlainKeyterms } from "../../../../frontend/ai/scripture/churchLexicon"
import { getAiKey } from "../../setup/aiKeys"
import { AudioEnhancerHost } from "../denoiserHost"
import { decapitalizeContinuation, EarshotLiveSegmenter, type LiveSegment } from "./EarshotLiveSegmenter"
import {
    buildWhisperPrompt,
    encodePcm16WavBuffer,
    filterForeignHallucinations,
    findRepeatedTail,
    int16ToFloat32,
    isMusicAnnotation,
    SAMPLE_RATE,
    type DriverCallbacks,
    type TranscriptionDriver
} from "../sttHelper"

export type CloudChunkedProvider = "groq" | "openai"

interface ProviderPreset {
    providerId: CloudChunkedProvider
    keyId: "groq" | "openai"
    label: string
    endpointUrl: string
    model: string
    responseFormat: "verbose_json" | "json"
}

const PROVIDER_PRESETS: Record<CloudChunkedProvider, ProviderPreset> = {
    groq: {
        providerId: "groq",
        keyId: "groq",
        label: "Groq Whisper Large-v3-Turbo",
        endpointUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
        model: "whisper-large-v3-turbo",
        responseFormat: "verbose_json"
    },
    openai: {
        providerId: "openai",
        keyId: "openai",
        label: "OpenAI GPT-4o-Mini Transcribe",
        endpointUrl: "https://api.openai.com/v1/audio/transcriptions",
        model: "gpt-4o-mini-transcribe",
        responseFormat: "json"
    }
}

const MIN_DECODE_SAMPLES = Math.round(0.24 * SAMPLE_RATE)
const MAX_SEGMENT_SAMPLES = Math.round(4.4 * SAMPLE_RATE)
const PARTIAL_EVERY_SAMPLES = Math.round(0.85 * SAMPLE_RATE)
const PARTIAL_MIN_MS = 750
const REQUEST_TIMEOUT_MS = 12_000

function frameRms(samples: Float32Array): number {
    if (!samples.length) return 0
    let sum = 0
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
    return Math.sqrt(sum / samples.length)
}

function endsSentence(text: string): boolean {
    return /[.!?]["')\]]*$/.test(text.trim())
}

/**
 * Shared pure-JS/HTTP online cloud STT driver for REST transcription endpoints
 * (Groq Whisper Large-v3-Turbo free tier and OpenAI GPT-4o-Mini Transcribe) with
 * local Silero/energy segmentation, Biblical prompt biasing, and serialized async dispatch.
 */
export class CloudChunkedTranscriber implements TranscriptionDriver {
    private readonly preset: ProviderPreset
    private readonly segmenter = new EarshotLiveSegmenter({ maxSegmentSamples: MAX_SEGMENT_SAMPLES })
    private readonly enhancer: AudioEnhancerHost
    private readonly activeLang: string
    private readonly strictEnglish: boolean
    private readonly worshipGate: boolean
    private readonly keyterms: string[]

    private apiKey = ""
    private stopped = false
    private paused = false
    private epoch = 0
    private busy = false
    private queue: LiveSegment[] = []
    private timer: NodeJS.Timeout | null = null
    private lastVersion = -1
    private nextPartialAtSample = 0
    private nextPartialAtMs = 0
    private openPartial = ""
    private recentTail = ""
    private continuing = false
    private lastVadState: "listening" | "speaking" | "processing" = "listening"
    private lastPartialCache: { startSample: number; speechFrames: number; text: string } | null = null

    constructor(
        provider: CloudChunkedProvider,
        options: SttEngineOptions,
        private onSegment: DriverCallbacks["onSegment"],
        private onError: DriverCallbacks["onError"],
        private onInterim?: DriverCallbacks["onInterim"],
        private onVadState?: DriverCallbacks["onVadState"],
        private onScene?: DriverCallbacks["onScene"],
        private onAudioHealth?: DriverCallbacks["onAudioHealth"]
    ) {
        this.preset = PROVIDER_PRESETS[provider]
        this.activeLang = (options.language || "en").trim().toLowerCase() || "en"
        this.strictEnglish = options.strictEnglishGuard !== false
        this.worshipGate = options.worshipGate !== false
        this.keyterms = buildPlainKeyterms(options, 32)
        this.enhancer = new AudioEnhancerHost({
            mode: options.denoiserMode || "off",
            modelPath: options.denoiserModelPath,
            inputProfile: options.inputProfile || "mic",
            onHealth: (health) => this.onAudioHealth?.(health)
        })
    }

    async start(): Promise<void> {
        this.apiKey = getAiKey(this.preset.keyId)
        if (!this.apiKey) {
            throw new Error(`${this.preset.label} API key is missing. Add it in Settings → Smart → Configuration.`)
        }
        this.stopped = false
        this.paused = false
        this.onScene?.("speech")
        this.setVad("listening")
    }

    pushAudio(buffer: Uint8Array): void {
        if (this.stopped || this.paused || !buffer?.byteLength) return
        const raw = int16ToFloat32(buffer)
        if (!raw.length) return
        const samples = this.enhancer.process(raw)
        if (!samples.length) return

        const finished = this.segmenter.feed(samples)
        if (finished.length > 0) {
            this.openPartial = ""
            for (const seg of finished) this.queue.push(seg)
            if (this.queue.length > 6) this.queue.splice(0, this.queue.length - 6)
            void this.drainQueue()
            return
        }

        if (this.segmenter.isSpeaking() && !this.busy && this.queue.length === 0) {
            this.setVad("speaking")
            this.schedulePartialCheck(40)
        }
    }

    flush(): void {
        if (this.stopped || this.paused) return
        const seg = this.segmenter.flush()
        if (seg && seg.audio.length >= MIN_DECODE_SAMPLES) {
            this.queue.push(seg)
            void this.drainQueue()
        }
    }

    pause(): void {
        this.paused = true
        this.resetState()
    }

    resume(): void {
        this.resetState()
        this.paused = false
    }

    async stop(): Promise<void> {
        this.stopped = true
        this.resetState()
    }

    getLoopback() {
        return this.enhancer.exportLoopback()
    }

    private resetState() {
        this.epoch++
        this.queue = []
        this.openPartial = ""
        this.lastPartialCache = null
        this.continuing = false
        this.lastVersion = -1
        this.nextPartialAtSample = 0
        this.nextPartialAtMs = 0
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
        try {
            this.enhancer.reset()
            this.segmenter.flush()
            this.onInterim?.("")
            this.setVad("listening")
        } catch {}
    }

    private schedulePartialCheck(delayMs: number) {
        if (this.timer || this.stopped || this.paused) return
        this.timer = setTimeout(() => {
            this.timer = null
            void this.stepPartial()
        }, delayMs)
    }

    private async stepPartial(): Promise<void> {
        if (this.stopped || this.paused || this.busy || this.queue.length > 0) return
        if (!this.segmenter.isSpeaking()) {
            this.lastPartialCache = null
            if (this.openPartial) {
                this.openPartial = ""
                this.onInterim?.("")
            }
            this.setVad("listening")
            return
        }

        const nowMs = performance.now()
        if (this.segmenter.version !== this.lastVersion && this.segmenter.totalSamples >= this.nextPartialAtSample && nowMs >= this.nextPartialAtMs) {
            this.lastVersion = this.segmenter.version
            const audio = this.segmenter.currentAudio()
            const speechFrames = this.segmenter.currentSpeechFrames()
            if (audio && audio.length >= MIN_DECODE_SAMPLES) {
                const startSample = Math.max(0, this.segmenter.totalSamples - audio.length)
                const myEpoch = this.epoch
                this.busy = true
                let decoded: { text: string; noSpeech: boolean } | null = null
                try {
                    decoded = await this.transcribeWav(audio)
                } catch (err) {
                    if (!this.stopped && !this.paused && myEpoch === this.epoch) {
                        this.onError(String((err as Error)?.message || err))
                    }
                } finally {
                    this.busy = false
                }
                if (this.stopped || this.paused || myEpoch !== this.epoch) {
                    if (this.queue.length > 0) void this.drainQueue()
                    return
                }
                this.nextPartialAtSample = this.segmenter.totalSamples + PARTIAL_EVERY_SAMPLES
                this.nextPartialAtMs = performance.now() + PARTIAL_MIN_MS

                if (decoded && !decoded.noSpeech && decoded.text) {
                    const text = filterForeignHallucinations(decoded.text, this.activeLang, this.strictEnglish, { isInterim: true })
                    if (text && !(this.worshipGate && isMusicAnnotation(text))) {
                        const out = this.continuing ? decapitalizeContinuation(text) : text
                        this.openPartial = out
                        this.lastPartialCache = { startSample, speechFrames, text: decoded.text }
                        this.onInterim?.(out)
                    }
                }
            }
        }

        if (this.queue.length > 0) {
            void this.drainQueue()
            return
        }
        if (this.segmenter.isSpeaking()) {
            this.schedulePartialCheck(120)
        }
    }

    private async drainQueue(): Promise<void> {
        if (this.busy || this.stopped || this.paused) return
        while (this.queue.length > 0 && !this.stopped && !this.paused) {
            const seg = this.queue.shift()!
            if (seg.audio.length < MIN_DECODE_SAMPLES) continue
            const myEpoch = this.epoch
            this.busy = true
            try {
                await this.emitSegment(seg, myEpoch)
            } finally {
                this.busy = false
            }
        }
        if (!this.stopped && !this.paused) {
            this.setVad(this.segmenter.isSpeaking() ? "speaking" : "listening")
        }
    }

    private async emitSegment(seg: LiveSegment, myEpoch: number): Promise<void> {
        this.setVad("processing")
        const rms = frameRms(seg.audio)
        const durationMs = Math.round((seg.audio.length / SAMPLE_RATE) * 1000)
        const lowRms = rms < 0.014

        const cachedText =
            !seg.forced &&
            this.lastPartialCache &&
            typeof seg.speechFrames === "number" &&
            seg.startSample === this.lastPartialCache.startSample &&
            seg.speechFrames === this.lastPartialCache.speechFrames &&
            this.lastPartialCache.text
                ? this.lastPartialCache.text
                : null
        this.lastPartialCache = null

        let rawText = cachedText
        if (!rawText) {
            try {
                const decoded = await this.transcribeWav(seg.audio)
                if (this.stopped || this.paused || myEpoch !== this.epoch) return
                if (decoded.noSpeech) {
                    this.onInterim?.("")
                    return
                }
                rawText = decoded.text
            } catch (err) {
                if (!this.stopped && !this.paused && myEpoch === this.epoch) {
                    this.onError(String((err as Error)?.message || err))
                }
                return
            }
        }

        let clean = (rawText || "").trim()
        const repIdx = findRepeatedTail(clean)
        if (repIdx >= 0) clean = clean.slice(0, repIdx).trim()
        const music = this.worshipGate && isMusicAnnotation(clean)
        clean = filterForeignHallucinations(clean, this.activeLang, this.strictEnglish, { durationMs, lowRms })
        if (!clean) {
            this.onInterim?.("")
            return
        }

        if (!music && this.continuing) clean = decapitalizeContinuation(clean)
        this.continuing = !music && seg.forced && !endsSentence(clean)
        if (!music) this.recentTail = `${this.recentTail} ${clean}`.trim().slice(-240)

        this.onSegment({
            text: clean,
            startMs: Math.round((seg.startSample / SAMPLE_RATE) * 1000),
            endMs: Math.round((seg.endSample / SAMPLE_RATE) * 1000),
            utteranceEnd: !seg.forced,
            music,
            lowRms,
            language: this.activeLang === "auto" ? "en" : this.activeLang.split(/[-_]/)[0] || "en"
        })
        this.onInterim?.("")
    }

    private async transcribeWav(samples: Float32Array): Promise<{ text: string; noSpeech: boolean }> {
        const wav = encodePcm16WavBuffer(samples, SAMPLE_RATE)
        const form = new FormData()
        form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav")
        form.append("model", this.preset.model)
        form.append("response_format", this.preset.responseFormat)
        form.append("temperature", "0")
        const lang = this.activeLang.split(/[-_]/)[0]
        if (lang && lang !== "auto") {
            form.append("language", lang)
        }
        const prompt = buildWhisperPrompt(this.keyterms, this.recentTail)
        if (prompt) form.append("prompt", prompt)

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
        try {
            const res = await fetch(this.preset.endpointUrl, {
                method: "POST",
                headers: { Authorization: `Bearer ${this.apiKey}` },
                body: form,
                signal: controller.signal
            })

            if (!res.ok) {
                const errText = await res.text().catch(() => "")
                if (res.status === 401 || res.status === 403) {
                    throw new Error(`${this.preset.label} rejected API key (${res.status}). Check Settings → Smart → Configuration.`)
                }
                throw new Error(`${this.preset.label} HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`)
            }

            const data = (await res.json()) as {
                text?: string
                segments?: Array<{ no_speech_prob?: number }>
            }
            const text = String(data?.text || "").trim()
            const segs = Array.isArray(data?.segments) ? data.segments : []
            const noSpeech = segs.length > 0 && segs.every((s) => typeof s.no_speech_prob === "number" && s.no_speech_prob > 0.72)
            return { text, noSpeech }
        } finally {
            clearTimeout(timer)
        }
    }

    private setVad(next: "listening" | "speaking" | "processing") {
        if (this.lastVadState === next) return
        this.lastVadState = next
        this.onVadState?.(next)
    }
}

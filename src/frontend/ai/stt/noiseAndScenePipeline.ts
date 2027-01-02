import { newToast } from "../../utils/common"
import type { SanctuaryScene } from "../../../types/ai/Ai"

export interface DspFrameSignals {
    rms: number
    spectralFlatness: number
    spectralFlux: number
    harmonicRatio: number
    zcr: number
}

export interface YamnetPrediction {
    label: string
    index: number
    score: number
}

export interface SceneEvaluation {
    scene: SanctuaryScene
    confidence: number
    subLabel: string
    crowdTriggered: boolean
    dsp: DspFrameSignals
}

const WORSHIP_KEYWORDS = /\b(singing|choir|music|musical instrument|vocal music|christian music|gospel music|keyboard|piano|organ|guitar|drum|synthesizer|percussion|orchestra|hymn|song|a capella|a cappella)\b/i
const PAD_KEYWORDS = /\b(keyboard|piano|organ|synthesizer|acoustic guitar|electric guitar|music)\b/i
const CROWD_KEYWORDS = /\b(applause|clapping|cheering|crowd|hubbub|babble|shout|bellow|whoop|yell|screaming|roar)\b/i
const CHANT_KEYWORD = /\b(chant|mantra)\b/i
const SPEECH_KEYWORDS = /\b(speech|conversation|narration|monologue)\b/i

export const CROWD_CHORUS_RE = /^(?:(?:a+m+e+n+|hallelujah|alleluia|praise\s+(?:god|the\s+lord|him|jesus)|glory(?:\s+to\s+god)?|preach(?:\s+it|\s+on)?|thank\s+you\s+(?:jesus|lord)|yes\s+(?:lord|sir)|that(?:'s|’s)\s+right)[!.,;\s]*){1,4}$/i
export const PRAYER_OPENER_RE = /\b(let\s+us\s+pray|let's\s+pray|shall\s+we\s+pray|join\s+me\s+in\s+prayer|bow\s+(?:down\s+)?(?:our|your)\s+heads|close\s+your\s+eyes|lift\s+(?:up\s+)?your\s+(?:hands|voice)\s+(?:and\s+)?(?:pray|to\s+the\s+lord)|begin\s+to\s+pray|talk\s+to\s+the\s+lord|heavenly\s+father(?:\s+we)?|dear\s+heavenly\s+father|father\s+god\s+we|father\s+in\s+(?:the\s+name\s+of\s+)?jesus|lord\s+(?:jesus\s+)?we\s+pray|spirit\s+of\s+the\s+living\s+god)\b/i
export const PRAYER_CLOSER_RE = /\b(?:in\s+jesus(?:'|’s)?\s+(?:mighty\s+)?name(?:\s+we\s+(?:pray|have\s+prayed))?(?:\b(?=\s*[.,!]|$))|amen\s+and\s+amen\b|you\s+may\s+(?:be\s+)?seated\b|open\s+your\s+bibles\b|turn\s+(?:your\s+bibles\s+)?(?:back\s+)?to\b|welcome\s+to\b|psalm\s+\d+\b|chapter\s+\d+\b)/i
const PRAYER_INVOCATION_RE = /\b(lord|father|jesus|holy\s+spirit|amen|thank\s+you|declare|decree|mercy|grace|blood\s+of\s+jesus|mighty\s+name|heal|anointing)\b/gi

// Reusable FFT scratch buffers (zero per-frame Float32Array churn during live audio analysis)
const FFT_N = 512
const FFT_RE = new Float32Array(FFT_N)
const FFT_IM = new Float32Array(FFT_N)

// Fast Radix-2 FFT magnitude spectrum (real signal, power-of-two length N <= 1024)
function computeMagnitudeSpectrum(samples: Float32Array): Float32Array {
    const N = FFT_N
    const re = FFT_RE
    const im = FFT_IM
    re.fill(0)
    im.fill(0)
    const copyLen = Math.min(N, samples.length)
    for (let i = 0; i < copyLen; i++) {
        // Hann window prevents spectral leakage
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (copyLen - 1 || 1)))
        re[i] = samples[i] * w
    }

    // In-place Cooley-Tukey bit-reversal permutation
    for (let i = 1, j = 0; i < N; i++) {
        let bit = N >> 1
        for (; j & bit; bit >>= 1) j ^= bit
        j ^= bit
        if (i < j) {
            const tr = re[i]
            re[i] = re[j]
            re[j] = tr
        }
    }

    for (let len = 2; len <= N; len <<= 1) {
        const half = len >> 1
        const ang = (-2 * Math.PI) / len
        const wRe = Math.cos(ang)
        const wIm = Math.sin(ang)
        for (let i = 0; i < N; i += len) {
            let curRe = 1
            let curIm = 0
            for (let j = 0; j < half; j++) {
                const uRe = re[i + j]
                const uIm = im[i + j]
                const vRe = re[i + j + half] * curRe - im[i + j + half] * curIm
                const vIm = re[i + j + half] * curIm + im[i + j + half] * curRe
                re[i + j] = uRe + vRe
                im[i + j] = uIm + vIm
                re[i + j + half] = uRe - vRe
                im[i + j + half] = uIm - vIm
                const nextRe = curRe * wRe - curIm * wIm
                curIm = curRe * wIm + curIm * wRe
                curRe = nextRe
            }
        }
    }

    const bins = N >> 1
    const mag = new Float32Array(bins)
    for (let k = 0; k < bins; k++) {
        mag[k] = Math.hypot(re[k], im[k])
    }
    return mag
}

/**
 * Audited zero-bug spectral analyzer replacing meyda@5.6.3's buggy spectralFlux.
 */
export function computeSpectralSignals(samples: Float32Array, prevMag: Float32Array | null): { signals: DspFrameSignals; mag: Float32Array } {
    const n = samples.length
    let sumSq = 0
    let zeroCrossings = 0
    for (let i = 0; i < n; i++) {
        sumSq += samples[i] * samples[i]
        if (i > 0 && ((samples[i - 1] >= 0 && samples[i] < 0) || (samples[i - 1] < 0 && samples[i] >= 0))) {
            zeroCrossings++
        }
    }
    const rms = Math.sqrt(sumSq / Math.max(1, n))
    const zcr = zeroCrossings / Math.max(1, n - 1)

    const mag = computeMagnitudeSpectrum(samples)
    const bins = mag.length
    let logSum = 0
    let arithSum = 0
    let flux = 0
    const eps = 1e-9

    // Focus between bin 3 (~94 Hz) and bin 192 (~6 kHz) at 16 kHz / 512 FFT
    const lo = 3
    const hi = Math.min(bins, 192)
    for (let k = lo; k < hi; k++) {
        const m = Math.max(eps, mag[k])
        logSum += Math.log(m)
        arithSum += m
        if (prevMag && k < prevMag.length) {
            const diff = m - prevMag[k]
            if (diff > 0) flux += diff
        }
    }
    const count = Math.max(1, hi - lo)
    const spectralFlatness = Math.min(1, Math.exp(logSum / count) / Math.max(eps, arithSum / count))
    const spectralFlux = flux / Math.max(1e-6, arithSum)

    // Pitch-period autocorrelation peak (80 Hz - 400 Hz => lag 40..200 samples @ 16 kHz)
    let bestCorr = 0
    if (rms > 0.004 && n >= 240) {
        const win = Math.min(256, n - 200)
        for (let lag = 40; lag <= 200; lag += 2) {
            let dot = 0
            let eA = 0
            let eB = 0
            for (let i = 0; i < win; i++) {
                const a = samples[i]
                const b = samples[i + lag]
                dot += a * b
                eA += a * a
                eB += b * b
            }
            const denom = Math.sqrt(eA * eB)
            if (denom > 1e-7) {
                const c = dot / denom
                if (c > bestCorr) bestCorr = c
            }
        }
    }

    return {
        signals: {
            rms,
            spectralFlatness,
            spectralFlux,
            harmonicRatio: Math.max(0, Math.min(1, bestCorr)),
            zcr
        },
        mag
    }
}

export class SanctuarySceneClassifier {
    private prevMag: Float32Array | null = null
    private scene: SanctuaryScene = "speech"
    private stableSceneBeforeCrowd: SanctuaryScene = "speech"
    private subLabel = ""
    private confidence = 1
    private worshipHits = 0
    private speechHits = 0
    private crowdHits = 0
    private crowdBurstFrames = 0
    private crowdShoutFrames = 0
    private worshipExitFrames = 0
    private padDurationMs = 0
    private rmsBaseline = 0.015
    private winFrames: Array<{ rms: number; flatness: number; harmonic: number }> = []
    private invocationHistory: Array<{ time: number; count: number; words: number }> = []
    private crowdCooldownUntil = 0
    private declarativeSpeechSince = 0
    private lastEvaluatedAt = 0

    evaluateFrame(
        samples: Float32Array,
        yamnet: YamnetPrediction[] | null,
        options: {
            worshipEnabled?: boolean
            crowdFilterEnabled?: boolean
            prayerDetectionEnabled?: boolean
            nowMs?: number
        } = {}
    ): SceneEvaluation {
        const now = options.nowMs ?? Date.now()
        const dt = this.lastEvaluatedAt ? Math.min(1000, Math.max(20, now - this.lastEvaluatedAt)) : 40
        this.lastEvaluatedAt = now

        const { signals, mag } = computeSpectralSignals(samples, this.prevMag)
        this.prevMag = mag

        // Slow adaptive speech/ambient baseline (does not rise instantaneously during bursts)
        if (signals.rms > 0.004 && signals.rms < this.rmsBaseline * 2.2) {
            this.rmsBaseline = this.rmsBaseline * 0.96 + signals.rms * 0.04
        } else if (signals.rms >= 0.004) {
            this.rmsBaseline = this.rmsBaseline * 0.992 + Math.min(signals.rms, this.rmsBaseline * 2.5) * 0.008
        }

        // Rolling 2.2s frame window (~65 frames @ 30-40ms) for sustained song/music/pad detection
        this.winFrames.push({ rms: signals.rms, flatness: signals.spectralFlatness, harmonic: signals.harmonicRatio })
        if (this.winFrames.length > 65) this.winFrames.shift()

        let speechScore = 0
        let worshipScore = 0
        let padScore = 0
        let crowdScore = 0
        let crowdShoutScore = 0
        let crowdApplauseScore = 0
        let chantScore = 0
        let topMusicLabel = ""
        let topMusicScore = 0

        if (yamnet && yamnet.length > 0) {
            for (const pred of yamnet) {
                if (SPEECH_KEYWORDS.test(pred.label)) speechScore = Math.max(speechScore, pred.score)
                if (WORSHIP_KEYWORDS.test(pred.label)) {
                    worshipScore += pred.score
                    if (pred.score > topMusicScore) {
                        topMusicScore = pred.score
                        topMusicLabel = pred.label
                    }
                }
                if (PAD_KEYWORDS.test(pred.label)) padScore += pred.score
                if (CROWD_KEYWORDS.test(pred.label)) {
                    crowdScore += pred.score
                    if (/applause|clapping/i.test(pred.label)) crowdApplauseScore += pred.score
                    else crowdShoutScore += pred.score
                }
                if (CHANT_KEYWORD.test(pred.label)) chantScore = Math.max(chantScore, pred.score)
            }
        }

        // Release crowd reaction cooldown automatically after 1.5s
        if (this.scene === "crowd_reaction" && now >= this.crowdCooldownUntil) {
            this.scene = this.stableSceneBeforeCrowd
            this.subLabel = this.scene === "prayer" ? "Prayer Mode" : this.scene === "worship" ? topMusicLabel || "Worship / Singing" : ""
        }

        const rmsRatio = signals.rms / Math.max(0.006, this.rmsBaseline)

        // 1. Congregation Shout ("Amen!" / Cheers) & Applause Transient Gate
        if (options.crowdFilterEnabled ?? true) {
            const yamnetStrongCrowd = Boolean(yamnet && crowdScore >= 0.34 && (crowdScore > speechScore * 0.68 || rmsRatio >= 1.6))
            if (yamnetStrongCrowd) this.crowdHits++
            else this.crowdHits = 0

            const unpitchedApplauseBurst = !yamnet && signals.rms > Math.max(0.035, this.rmsBaseline * 1.65) && signals.spectralFlatness > 0.34 && signals.harmonicRatio < 0.30
            if (unpitchedApplauseBurst) this.crowdBurstFrames++
            else this.crowdBurstFrames = 0

            const vocalShoutBurst = !yamnet && signals.rms >= Math.max(0.06, this.rmsBaseline * 2.2) && signals.spectralFlux >= 0.14
            if (vocalShoutBurst) this.crowdShoutFrames++
            else this.crowdShoutFrames = 0

            const fastYamnetSpike = Boolean(yamnet && (crowdScore >= 0.52 || (yamnetStrongCrowd && rmsRatio >= 1.65)))
            const acousticCrowdBurst = fastYamnetSpike || this.crowdHits >= 2 || this.crowdBurstFrames >= 4 || this.crowdShoutFrames >= 4
            if (acousticCrowdBurst) {
                if (this.scene !== "crowd_reaction") {
                    this.stableSceneBeforeCrowd = this.scene === "worship" ? "worship" : this.scene === "prayer" ? "prayer" : "speech"
                }
                this.scene = "crowd_reaction"
                this.subLabel =
                    crowdApplauseScore > crowdShoutScore || this.crowdBurstFrames >= 4
                        ? "Congregation: Applause"
                        : "Congregation: Amen / Shout"
                this.confidence = Math.max(0.7, Math.min(1, crowdScore || signals.spectralFlatness || 0.78))
                this.crowdCooldownUntil = now + 1500
                return { scene: this.scene, confidence: this.confidence, subLabel: this.subLabel, crowdTriggered: true, dsp: signals }
            }
        }

        if (this.scene === "crowd_reaction") {
            return { scene: this.scene, confidence: this.confidence, subLabel: this.subLabel, crowdTriggered: false, dsp: signals }
        }

        // Windowed DSP stats for song/worship & background pad detection
        let activeFrames = 0
        let tonalFrames = 0
        let flatSum = 0
        if (this.winFrames.length >= 28) {
            for (const f of this.winFrames) {
                if (f.rms > 0.008) {
                    activeFrames++
                    flatSum += f.flatness
                    if (f.harmonic >= 0.36 || f.flatness < 0.22) tonalFrames++
                }
            }
        }
        const activeRatio = this.winFrames.length ? activeFrames / this.winFrames.length : 0
        const tonalRatio = activeFrames > 0 ? tonalFrames / activeFrames : 0
        const avgFlatness = activeFrames > 0 ? flatSum / activeFrames : 1

        // 2. Worship / Singing Gate (YAMNet neural OR sliding-window sustained harmonic/continuous song DSP)
        if (options.worshipEnabled ?? true) {
            const yamnetWorship = Boolean(
                yamnet &&
                    ((worshipScore > speechScore && worshipScore >= 0.45) ||
                        (worshipScore >= 0.36 && worshipScore >= speechScore * 0.78 && tonalRatio >= 0.45))
            )
            const yamnetStrongSpeech = Boolean(yamnet && speechScore > worshipScore + 0.14 && worshipScore < 0.32)

            if (yamnetWorship) {
                this.worshipHits++
                this.speechHits = 0
            } else if (yamnetStrongSpeech) {
                this.speechHits++
                this.worshipHits = 0
            }

            const dspWorshipActive =
                !yamnet &&
                this.winFrames.length >= 36 &&
                activeRatio >= 0.80 &&
                tonalRatio >= 0.50 &&
                avgFlatness < 0.24

            if (this.worshipHits >= 2 || dspWorshipActive) {
                this.worshipExitFrames = 0
                this.scene = "worship"
                this.subLabel = topMusicLabel ? `Worship (${topMusicLabel})` : "Worship / Song"
                this.confidence = Math.max(0.68, Math.min(1, worshipScore || tonalRatio))
                return { scene: this.scene, confidence: this.confidence, subLabel: this.subLabel, crowdTriggered: false, dsp: signals }
            }

            if (this.scene === "worship") {
                const dspCleared = !yamnet && this.winFrames.length >= 28 && (tonalRatio < 0.34 || activeRatio < 0.65)
                if ((yamnet && this.speechHits >= 2) || dspCleared) {
                    this.worshipExitFrames++
                    if (!yamnet && this.worshipExitFrames < 25) {
                        return { scene: this.scene, confidence: this.confidence, subLabel: this.subLabel, crowdTriggered: false, dsp: signals }
                    }
                    this.worshipExitFrames = 0
                    this.scene = "speech"
                    this.subLabel = ""
                } else {
                    this.worshipExitFrames = 0
                }
            }
        }

        // 3. Prayer Mode (YAMNet Chant OR sustained soft pad behind speech)
        if (options.prayerDetectionEnabled ?? true) {
            const softPadBehindSpeech =
                (yamnet && padScore >= 0.10 && padScore <= 0.42 && speechScore >= 0.22) ||
                (!yamnet && this.winFrames.length >= 36 && signals.rms >= 0.008 && signals.rms <= 0.048 && tonalRatio >= 0.44 && avgFlatness < 0.22)

            if (softPadBehindSpeech) this.padDurationMs += dt
            else this.padDurationMs = Math.max(0, this.padDurationMs - dt * 1.5)

            if (chantScore >= 0.26 || (this.padDurationMs >= 3800 && this.scene === "speech")) {
                this.scene = "prayer"
                this.subLabel = chantScore >= 0.26 ? "Prayer / Chant" : "Prayer Mode (Altar Pad)"
                this.confidence = Math.max(0.7, chantScore || 0.74)
                this.declarativeSpeechSince = 0
            } else if (this.scene === "prayer") {
                const padActive = padScore >= 0.10 || topMusicScore >= 0.12 || (signals.spectralFlatness < 0.22 && signals.harmonicRatio > 0.40)
                if (!padActive && signals.rms > 0.015) {
                    if (!this.declarativeSpeechSince) this.declarativeSpeechSince = now
                    if (now - this.declarativeSpeechSince >= 6000 && this.scene === "prayer") {
                        this.scene = "speech"
                        this.subLabel = ""
                        this.declarativeSpeechSince = 0
                    }
                } else {
                    this.declarativeSpeechSince = 0
                }
            }
        }

        return {
            scene: this.scene,
            confidence: this.scene === "speech" ? Math.max(0.75, speechScore) : this.confidence,
            subLabel: this.subLabel,
            crowdTriggered: false,
            dsp: signals
        }
    }

    evaluateTranscript(
        text: string,
        avgConfidence: number | undefined,
        options: {
            crowdFilterEnabled?: boolean
            prayerDetectionEnabled?: boolean
            nowMs?: number
        } = {}
    ): SceneEvaluation | null {
        const clean = text.trim()
        if (!clean) return null
        const now = options.nowMs ?? Date.now()

        if ((options.crowdFilterEnabled ?? true) && CROWD_CHORUS_RE.test(clean)) {
            if (this.scene !== "crowd_reaction") {
                this.stableSceneBeforeCrowd = this.scene === "worship" ? "worship" : this.scene === "prayer" ? "prayer" : "speech"
            }
            this.scene = "crowd_reaction"
            this.subLabel = `Congregation: ${clean.slice(0, 24)}`
            this.confidence = 0.9
            this.crowdCooldownUntil = now + 1500
            return {
                scene: this.scene,
                confidence: 0.9,
                subLabel: this.subLabel,
                crowdTriggered: true,
                dsp: { rms: 0, spectralFlatness: 0, spectralFlux: 0, harmonicRatio: 0, zcr: 0 }
            }
        }

        if (options.prayerDetectionEnabled ?? true) {
            if ((this.scene === "prayer" || this.stableSceneBeforeCrowd === "prayer") && PRAYER_CLOSER_RE.test(clean)) {
                this.scene = "speech"
                this.stableSceneBeforeCrowd = "speech"
                this.subLabel = ""
                this.invocationHistory = []
                this.padDurationMs = 0
                this.confidence = 0.9
                return {
                    scene: "speech",
                    confidence: 0.9,
                    subLabel: "",
                    crowdTriggered: false,
                    dsp: { rms: 0, spectralFlatness: 0, spectralFlux: 0, harmonicRatio: 0, zcr: 0 }
                }
            }

            if (PRAYER_OPENER_RE.test(clean)) {
                this.scene = "prayer"
                this.subLabel = "Prayer Mode"
                this.declarativeSpeechSince = 0
                this.confidence = 0.92
                return {
                    scene: "prayer",
                    confidence: 0.92,
                    subLabel: "Prayer Mode",
                    crowdTriggered: false,
                    dsp: { rms: 0, spectralFlatness: 0, spectralFlux: 0, harmonicRatio: 0, zcr: 0 }
                }
            }

            const invocations = clean.match(PRAYER_INVOCATION_RE)?.length || 0
            const words = clean.split(/\s+/).filter(Boolean).length
            if (invocations > 0) {
                this.invocationHistory.push({ time: now, count: invocations, words })
            }
            this.invocationHistory = this.invocationHistory.filter((entry) => now - entry.time <= 20_000)

            const rollingInvocations = this.invocationHistory.reduce((sum, e) => sum + e.count, 0)
            const rollingWords = this.invocationHistory.reduce((sum, e) => sum + e.words, 0)

            if (
                this.scene !== "worship" &&
                ((invocations >= 3 && words <= 24) ||
                    (rollingInvocations >= 3 && rollingWords <= 45) ||
                    (this.padDurationMs >= 1800 && rollingInvocations >= 2) ||
                    (typeof avgConfidence === "number" && avgConfidence < 48 && words >= 6 && invocations >= 1))
            ) {
                this.scene = "prayer"
                this.subLabel = "Intercessory Prayer"
                this.declarativeSpeechSince = 0
                this.confidence = 0.78
                return {
                    scene: "prayer",
                    confidence: 0.78,
                    subLabel: "Intercessory Prayer",
                    crowdTriggered: false,
                    dsp: { rms: 0, spectralFlatness: 0, spectralFlux: 0, harmonicRatio: 0, zcr: 0 }
                }
            }
        }

        return null
    }

    reset() {
        this.prevMag = null
        this.scene = "speech"
        this.stableSceneBeforeCrowd = "speech"
        this.subLabel = ""
        this.confidence = 1
        this.worshipHits = 0
        this.speechHits = 0
        this.crowdHits = 0
        this.crowdBurstFrames = 0
        this.crowdShoutFrames = 0
        this.worshipExitFrames = 0
        this.padDurationMs = 0
        this.rmsBaseline = 0.015
        this.winFrames = []
        this.invocationHistory = []
        this.crowdCooldownUntil = 0
        this.declarativeSpeechSince = 0
    }
}

// MediaPipe AudioClassifier runtime singleton (lazy loaded when YAMNet is installed locally)
let audioClassifier: any = null
let audioClassifierLoading: Promise<any> | null = null
const YAMNET_RING_SAMPLES = 15600 // 975ms at 16 kHz

export class SceneClassifierHost {
    private ring = new Float32Array(YAMNET_RING_SAMPLES)
    private ringPos = 0
    private ringFilled = false
    private lastClassifyAt = 0
    private busy = false
    private latestYamnet: YamnetPrediction[] | null = null
    readonly fsm = new SanctuarySceneClassifier()

    async warmup(enabled: boolean): Promise<boolean> {
        if (!enabled) return false
        if (audioClassifier) return true
        if (audioClassifierLoading) return Boolean(await audioClassifierLoading)

        audioClassifierLoading = (async () => {
            const origLog = console.log
            const origInfo = console.info
            const origWarn = console.warn
            const origErr = console.error
            const shouldSilenceTfliteNoise = (args: unknown[]) => {
                const msg = args.map((a) => String(a ?? "")).join(" ")
                return msg.includes("Created TensorFlow Lite XNNPACK delegate") || msg.includes("inference_feedback_manager.cc")
            }
            console.log = (...args) => {
                if (!shouldSilenceTfliteNoise(args)) origLog.apply(console, args)
            }
            console.info = (...args) => {
                if (!shouldSilenceTfliteNoise(args)) origInfo.apply(console, args)
            }
            console.warn = (...args) => {
                if (!shouldSilenceTfliteNoise(args)) origWarn.apply(console, args)
            }
            console.error = (...args) => {
                if (!shouldSilenceTfliteNoise(args)) origErr.apply(console, args)
            }
            try {
                const { AudioClassifier, FilesetResolver } = await import("@mediapipe/tasks-audio")
                const wasmRoot = new URL("./assets/stt-runtime/mediapipe", window.location.href).href
                const audioFileset = await FilesetResolver.forAudioTasks(wasmRoot)
                audioClassifier = await AudioClassifier.createFromOptions(audioFileset, {
                    baseOptions: {
                        modelAssetPath: "freeshow-ai://bin/scene-classifier/yamnet.tflite"
                    },
                    maxResults: 6,
                    scoreThreshold: 0.08
                })
                return audioClassifier
            } catch (err) {
                origInfo.call(console, "[SceneClassifier] YAMNet model unavailable locally, using audited custom DSP fallback:", (err as Error)?.message || err)
                return null
            } finally {
                console.log = origLog
                console.info = origInfo
                console.warn = origWarn
                console.error = origErr
            }
        })()

        const instance = await audioClassifierLoading
        if (!instance) audioClassifierLoading = null
        return Boolean(instance)
    }

    pushSamples(samples: Float32Array, useYamnet: boolean) {
        for (let i = 0; i < samples.length; i++) {
            this.ring[this.ringPos++] = samples[i]
            if (this.ringPos >= YAMNET_RING_SAMPLES) {
                this.ringPos = 0
                this.ringFilled = true
            }
        }

        const now = performance.now()
        if (useYamnet && audioClassifier && this.ringFilled && !this.busy && now - this.lastClassifyAt >= 480) {
            this.lastClassifyAt = now
            this.busy = true
            // Reorder circular buffer chronologically before calling YAMNet with EXPLICIT 16000 Hz sampleRate!
            const windowBuf = new Float32Array(YAMNET_RING_SAMPLES)
            const tailLen = YAMNET_RING_SAMPLES - this.ringPos
            windowBuf.set(this.ring.subarray(this.ringPos), 0)
            windowBuf.set(this.ring.subarray(0, this.ringPos), tailLen)

            Promise.resolve()
                .then(() => {
                    // Explicit 16000 Hz sample rate avoids MediaPipe's 48000 Hz default bug
                    const res = audioClassifier.classify(windowBuf, 16000)
                    const cats = res?.[0]?.classifications?.[0]?.categories || []
                    this.latestYamnet = cats.map((c: any) => ({
                        label: String(c.categoryName || c.displayName || ""),
                        index: Number(c.index ?? -1),
                        score: Number(c.score ?? 0)
                    }))
                })
                .catch((err) => {
                    console.warn("[SceneClassifier] YAMNet classify warning:", err)
                })
                .finally(() => {
                    this.busy = false
                })
        }
    }

    evaluate(samples: Float32Array, opts: { worshipEnabled?: boolean; crowdFilterEnabled?: boolean; prayerDetectionEnabled?: boolean }): SceneEvaluation {
        return this.fsm.evaluateFrame(samples, this.latestYamnet, opts)
    }

    evaluateText(text: string, confidence: number | undefined, opts: { crowdFilterEnabled?: boolean; prayerDetectionEnabled?: boolean }): SceneEvaluation | null {
        return this.fsm.evaluateTranscript(text, confidence, opts)
    }

    notifyMissingYamnet() {
        newToast("YAMNet Worship Classifier is not installed. Go to Settings → Smart → Models to install it, or using Fast DSP mode.")
    }
}

export const sharedSceneHost = new SceneClassifierHost()


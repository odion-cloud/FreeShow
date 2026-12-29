import type { AudioHealthMetrics, DenoiserMode } from "../../../types/ai/AiSettings"

export const PIPELINE_SAMPLE_RATE = 16000
export const LOOPBACK_SECONDS = 5
export const LOOPBACK_SAMPLES = PIPELINE_SAMPLE_RATE * LOOPBACK_SECONDS
const SNR_BYPASS_THRESHOLD_DB = 16
const DEFAULT_OA_BETA = 0.2

export function computeRms(samples: Float32Array, start = 0, end = samples.length): number {
    const len = end - start
    if (len <= 0) return 0
    let sq = 0
    for (let i = start; i < end; i++) {
        const v = samples[i]
        sq += v * v
    }
    return Math.sqrt(sq / len)
}

export function rmsToDbfs(rms: number): number {
    return 20 * Math.log10(Math.max(1e-6, rms))
}

export function float32ToInt16Bytes(samples: Float32Array): Uint8Array {
    const out = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]))
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
    }
    return new Uint8Array(out.buffer)
}

/**
 * Sample-aligned Observation Adding (OA) mixer:
 *   x_out[i] = beta * raw[i] + (1 - beta) * denoised[i]
 * Prevents nonlinear neural denoising artifacts from degrading plosive/fricative consonants in ASR.
 */
export function blendObservationAdding(rawSamples: Float32Array, denoisedSamples: Float32Array, beta = DEFAULT_OA_BETA): Float32Array {
    const len = Math.min(rawSamples.length, denoisedSamples.length)
    if (len <= 0) return new Float32Array(0)
    if (beta >= 0.999) return rawSamples.subarray(0, len).slice()
    const dry = Math.max(0, Math.min(1, beta))
    const wet = 1 - dry
    const out = new Float32Array(len)
    for (let i = 0; i < len; i++) {
        out[i] = Math.max(-1, Math.min(1, dry * rawSamples[i] + wet * denoisedSamples[i]))
    }
    return out
}

/**
 * Speech-gated AGC running strictly after denoising + Observation Adding.
 * Gain adapts ONLY when speech is active and freezes during non-speech pauses so room HVAC never pumps.
 */
export class SpeechGatedAgc {
    private currentGain = 1.0

    reset() {
        this.currentGain = 1.0
    }

    process(samples: Float32Array, isSpeech: boolean, opts?: { targetRms?: number; minSpeechRms?: number; maxGain?: number; bypass?: boolean }): Float32Array {
        if (!samples.length) return samples
        if (opts?.bypass) {
            this.currentGain = 1.0
            return samples
        }

        const targetRms = opts?.targetRms ?? 0.075
        const minSpeechRms = opts?.minSpeechRms ?? 0.008
        const maxGain = opts?.maxGain ?? 2.4

        if (isSpeech) {
            const rms = computeRms(samples)
            if (rms >= minSpeechRms) {
                const desired = Math.min(maxGain, Math.max(1.0, targetRms / rms))
                this.currentGain += (desired - this.currentGain) * 0.16
            }
        }
        // Freeze currentGain when !isSpeech so silence / ambient noise frames are never boosted up

        if (this.currentGain <= 1.03) return samples

        const out = new Float32Array(samples.length)
        const knee = 0.86
        for (let i = 0; i < samples.length; i++) {
            let v = samples[i] * this.currentGain
            const abs = Math.abs(v)
            if (abs > knee) {
                v = Math.sign(v) * Math.min(0.97, knee + (abs - knee) / 6.0)
            }
            out[i] = v
        }
        return out
    }
}

interface HealthStatEntry {
    samples: number
    rawSq: number
    cleanSq: number
    isSpeech: boolean
}

/**
 * Tracks 5-second VAD-segmented SNR metrics (`snrInDb`, `snrOutDb`, `noiseAttenDb`, `speechDeltaDb`)
 * and stores matching 5-second circular PCM ring buffers for raw vs. AI-ready A/B playback verification.
 */
export class AudioHealthTracker {
    private readonly maxFrames = 260
    private stats: HealthStatEntry[] = []
    private noiseFloorHistory: number[] = []
    private noiseFloor = 0.0008

    private rawRing = new Float32Array(LOOPBACK_SAMPLES)
    private cleanRing = new Float32Array(LOOPBACK_SAMPLES)
    private writePos = 0
    private totalRecorded = 0

    reset() {
        this.stats = []
        this.noiseFloorHistory = []
        this.noiseFloor = 0.0008
        this.rawRing.fill(0)
        this.cleanRing.fill(0)
        this.writePos = 0
        this.totalRecorded = 0
    }

    classifyFrame(rawSamples: Float32Array): boolean {
        const rms = computeRms(rawSamples)
        if (this.noiseFloorHistory.length < 150 || rms <= this.noiseFloor * 1.8) {
            this.noiseFloorHistory.push(rms)
            if (this.noiseFloorHistory.length > 150) this.noiseFloorHistory.shift()
            const sorted = [...this.noiseFloorHistory].sort((a, b) => a - b)
            this.noiseFloor = Math.min(0.015, sorted[Math.floor(sorted.length * 0.1)] ?? rms)
        }
        return rms > Math.max(0.0025, 2.8 * this.noiseFloor)
    }

    record(rawSamples: Float32Array, cleanSamples: Float32Array, explicitSpeech?: boolean): boolean {
        const len = Math.min(rawSamples.length, cleanSamples.length)
        if (len <= 0) return false

        const isSpeech = explicitSpeech ?? this.classifyFrame(rawSamples.subarray(0, len))

        let rawSq = 0
        let cleanSq = 0
        for (let i = 0; i < len; i++) {
            const r = rawSamples[i]
            const c = cleanSamples[i]
            rawSq += r * r
            cleanSq += c * c

            const idx = (this.writePos + i) % LOOPBACK_SAMPLES
            this.rawRing[idx] = r
            this.cleanRing[idx] = c
        }
        this.writePos = (this.writePos + len) % LOOPBACK_SAMPLES
        this.totalRecorded = Math.min(LOOPBACK_SAMPLES, this.totalRecorded + len)

        this.stats.push({ samples: len, rawSq, cleanSq, isSpeech })
        if (this.stats.length > this.maxFrames) this.stats.shift()
        return isSpeech
    }

    getMetrics(denoiser: DenoiserMode, bypassed: boolean): AudioHealthMetrics {
        let speechSamples = 0
        let speechRawSq = 0
        let speechCleanSq = 0
        let noiseSamples = 0
        let noiseRawSq = 0
        let noiseCleanSq = 0

        for (const s of this.stats) {
            if (s.isSpeech) {
                speechSamples += s.samples
                speechRawSq += s.rawSq
                speechCleanSq += s.cleanSq
            } else {
                noiseSamples += s.samples
                noiseRawSq += s.rawSq
                noiseCleanSq += s.cleanSq
            }
        }

        const hasSpeech = speechSamples > 0
        const hasNoise = noiseSamples > 0
        const hasBaseline = speechSamples >= 3200 && noiseSamples >= 3200
        const speechRawDb = hasSpeech ? rmsToDbfs(Math.sqrt(speechRawSq / speechSamples)) : -45
        const speechCleanDb = hasSpeech ? rmsToDbfs(Math.sqrt(speechCleanSq / speechSamples)) : speechRawDb
        const noiseRawDb = hasNoise ? rmsToDbfs(Math.sqrt(noiseRawSq / noiseSamples)) : -65
        const noiseCleanDb = hasNoise ? rmsToDbfs(Math.sqrt(noiseCleanSq / noiseSamples)) : noiseRawDb

        const snrInDb = Math.round((speechRawDb - noiseRawDb) * 10) / 10
        const snrOutDb = Math.round((speechCleanDb - noiseCleanDb) * 10) / 10
        const noiseAttenDb = Math.round((noiseRawDb - noiseCleanDb) * 10) / 10
        const speechDeltaDb = hasSpeech ? Math.round((speechCleanDb - speechRawDb) * 10) / 10 : 0

        let status: AudioHealthMetrics["status"] = "green"
        let label = "Filtered Ready"

        if (bypassed || (hasBaseline && snrInDb >= SNR_BYPASS_THRESHOLD_DB && Math.abs(speechDeltaDb) <= 2.0)) {
            status = "green"
            label = hasBaseline && snrInDb >= SNR_BYPASS_THRESHOLD_DB ? "Clean Feed — Bypassed" : "Direct Clean Feed"
        } else if (hasSpeech && speechDeltaDb < -3.0) {
            status = "red"
            label = "Speech Clipped"
        } else if (hasNoise && snrOutDb < 12) {
            status = "red"
            label = "Heavy Background Noise"
        } else if (!hasBaseline || (snrOutDb >= 18 && Math.abs(speechDeltaDb) <= 2.0)) {
            status = "green"
            label = !hasBaseline ? "Calibrating Mic..." : denoiser === "off" ? "Clean Mic Feed" : "Filtered Ready"
        } else {
            status = "amber"
            label = "Moderate Room Noise"
        }

        return {
            denoiser,
            bypassed,
            hasBaseline,
            snrInDb,
            snrOutDb,
            noiseAttenDb,
            speechDeltaDb,
            status,
            label,
            updatedAt: Date.now()
        }
    }

    exportLoopback(): { rawPcm16: Uint8Array; cleanPcm16: Uint8Array; sampleRate: number; durationMs: number } {
        const count = this.totalRecorded
        if (count <= 0) {
            return { rawPcm16: new Uint8Array(0), cleanPcm16: new Uint8Array(0), sampleRate: PIPELINE_SAMPLE_RATE, durationMs: 0 }
        }

        const rawOrdered = new Float32Array(count)
        const cleanOrdered = new Float32Array(count)
        if (count < LOOPBACK_SAMPLES) {
            rawOrdered.set(this.rawRing.subarray(0, count))
            cleanOrdered.set(this.cleanRing.subarray(0, count))
        } else {
            const tail = LOOPBACK_SAMPLES - this.writePos
            rawOrdered.set(this.rawRing.subarray(this.writePos), 0)
            rawOrdered.set(this.rawRing.subarray(0, this.writePos), tail)
            cleanOrdered.set(this.cleanRing.subarray(this.writePos), 0)
            cleanOrdered.set(this.cleanRing.subarray(0, this.writePos), tail)
        }

        return {
            rawPcm16: float32ToInt16Bytes(rawOrdered),
            cleanPcm16: float32ToInt16Bytes(cleanOrdered),
            sampleRate: PIPELINE_SAMPLE_RATE,
            durationMs: Math.round((count / PIPELINE_SAMPLE_RATE) * 1000)
        }
    }
}

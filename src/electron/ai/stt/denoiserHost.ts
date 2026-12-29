import fs from "fs"
import type { AudioHealthMetrics, DenoiserMode, SttInputProfile } from "../../../types/ai/AiSettings"
import { AudioHealthTracker, blendObservationAdding, PIPELINE_SAMPLE_RATE, SpeechGatedAgc } from "./audioPipeline"

const OA_DEFAULT_BETA = 0.2
const SNR_AUTO_BYPASS_DB = 16
const HEALTH_EMIT_INTERVAL_MS = 950

export class AudioEnhancerHost {
    private denoiser: any = null
    private activeMode: DenoiserMode = "off"
    private inputProfile: SttInputProfile = "mic"
    private beta = OA_DEFAULT_BETA
    private rawQueue: Float32Array = new Float32Array(0)
    private health = new AudioHealthTracker()
    private agc = new SpeechGatedAgc()
    private lastHealthEmitAt = 0
    private onHealth?: (metrics: AudioHealthMetrics) => void

    constructor(opts?: {
        mode?: DenoiserMode
        modelPath?: string
        inputProfile?: SttInputProfile
        beta?: number
        onHealth?: (metrics: AudioHealthMetrics) => void
    }) {
        this.inputProfile = opts?.inputProfile || "mic"
        this.beta = opts?.beta ?? OA_DEFAULT_BETA
        this.onHealth = opts?.onHealth

        // Keep neural denoiser off unless explicitly enabled by user (DPDFNet/GTCRN can smear accented formants & add ~0.3 RTF CPU load)
        const wantedMode: DenoiserMode = opts?.mode || "off"
        if (wantedMode !== "off" && opts?.modelPath && fs.existsSync(opts.modelPath)) {
            try {
                const sherpa = require("sherpa-onnx-node") as any
                const modelCfg =
                    wantedMode === "dpdfnet"
                        ? { dpdfnet: { model: opts.modelPath, attenuationLimitDb: 14 }, numThreads: 1, provider: "cpu", debug: 0 }
                        : { gtcrn: { model: opts.modelPath }, numThreads: 1, provider: "cpu", debug: 0 }

                this.denoiser = new sherpa.OnlineSpeechDenoiser({ model: modelCfg })
                this.activeMode = wantedMode
            } catch (err) {
                console.warn(`[AudioEnhancer] Could not initialize ${wantedMode} denoiser, continuing cleanly without neural filter:`, err)
                this.denoiser = null
                this.activeMode = "off"
            }
        }
    }

    getMode(): DenoiserMode {
        return this.activeMode
    }

    process(rawSamples: Float32Array): Float32Array {
        if (!rawSamples.length) return rawSamples

        const isSpeech = this.health.classifyFrame(rawSamples)
        const currentStats = this.health.getMetrics(this.activeMode, false)
        const autoBypass =
            this.inputProfile === "soundboard" ||
            this.activeMode === "off" ||
            !currentStats.hasBaseline ||
            Boolean(currentStats.snrInDb >= SNR_AUTO_BYPASS_DB && currentStats.noiseAttenDb >= -2)

        let denoisedAligned = rawSamples
        let rawAligned = rawSamples

        if (this.denoiser && !autoBypass) {
            const combinedRaw = new Float32Array(this.rawQueue.length + rawSamples.length)
            combinedRaw.set(this.rawQueue, 0)
            combinedRaw.set(rawSamples, this.rawQueue.length)

            try {
                // enableExternalBuffer=false avoids Chromium V8 external-buffer traps inside Electron UtilityProcess
                const result = this.denoiser.run({ samples: rawSamples, sampleRate: PIPELINE_SAMPLE_RATE, enableExternalBuffer: false })
                const out = result?.samples instanceof Float32Array ? result.samples : new Float32Array(0)
                if (out.length > 0) {
                    const take = Math.min(combinedRaw.length, out.length)
                    rawAligned = combinedRaw.subarray(0, take)
                    denoisedAligned = blendObservationAdding(rawAligned, out.subarray(0, take), this.beta)
                    this.rawQueue = combinedRaw.slice(take)
                } else {
                    this.rawQueue = combinedRaw
                    return new Float32Array(0)
                }
            } catch (err) {
                console.warn("[AudioEnhancer] Denoiser frame failed, bypassing cleanly:", err)
                this.denoiser = null
                this.activeMode = "off"
                this.rawQueue = new Float32Array(0)
                rawAligned = rawSamples
                denoisedAligned = rawSamples
            }
        } else {
            this.rawQueue = new Float32Array(0)
        }

        // Apply speech-gated AGC strictly AFTER Denoiser + Observation Adding
        const finalClean = this.agc.process(denoisedAligned, isSpeech, {
            bypass: this.inputProfile === "soundboard" || autoBypass,
            targetRms: this.inputProfile === "room" ? 0.08 : 0.065,
            minSpeechRms: 0.008,
            maxGain: this.inputProfile === "room" ? 2.4 : 1.7
        })

        this.health.record(rawAligned, finalClean, isSpeech)

        const now = Date.now()
        if (this.onHealth && now - this.lastHealthEmitAt >= HEALTH_EMIT_INTERVAL_MS) {
            this.lastHealthEmitAt = now
            this.onHealth(this.health.getMetrics(this.activeMode, autoBypass))
        }

        return finalClean
    }

    flush(): Float32Array {
        if (!this.denoiser) return new Float32Array(0)
        try {
            const res = this.denoiser.flush(false)
            const out = res?.samples instanceof Float32Array ? res.samples : new Float32Array(0)
            if (!out.length) {
                this.rawQueue = new Float32Array(0)
                return new Float32Array(0)
            }
            const take = Math.min(this.rawQueue.length, out.length)
            const mixed = take > 0 ? blendObservationAdding(this.rawQueue.subarray(0, take), out.subarray(0, take), this.beta) : out
            this.rawQueue = new Float32Array(0)
            return mixed
        } catch {
            this.rawQueue = new Float32Array(0)
            return new Float32Array(0)
        }
    }

    reset() {
        this.rawQueue = new Float32Array(0)
        this.agc.reset()
        try {
            this.denoiser?.reset?.()
        } catch {}
    }

    getHealthMetrics(): AudioHealthMetrics {
        const raw = this.health.getMetrics(this.activeMode, false)
        const bypassed = this.activeMode === "off" || this.inputProfile === "soundboard" || Boolean(raw.hasBaseline && raw.snrInDb >= SNR_AUTO_BYPASS_DB)
        return this.health.getMetrics(this.activeMode, bypassed)
    }

    exportLoopback() {
        return {
            ...this.health.exportLoopback(),
            health: this.getHealthMetrics()
        }
    }
}

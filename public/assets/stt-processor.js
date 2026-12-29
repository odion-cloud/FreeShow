const TARGET_SAMPLE_RATE = 16000
const OUTPUT_SAMPLE_COUNT = 320 // 20ms @ 16 kHz for sub-250ms live streaming
const FIR_HALF_TAPS = 12 // 25-tap Hann windowed-sinc low-pass kernel

function buildLowPassKernel(inputRate, outputRate) {
    const cutoff = Math.min(outputRate * 0.45, inputRate * 0.45) / inputRate
    const size = FIR_HALF_TAPS * 2 + 1
    const kernel = new Float32Array(size)
    let sum = 0
    for (let i = 0; i < size; i++) {
        const n = i - FIR_HALF_TAPS
        const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n)
        // Hann window
        const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)))
        const val = sinc * win
        kernel[i] = val
        sum += val
    }
    if (sum > 0) {
        for (let i = 0; i < size; i++) kernel[i] /= sum
    }
    return kernel
}

function applySoftPulpitGain(samples, noiseFloorRms = 0.004) {
    let sq = 0
    for (let i = 0; i < samples.length; i++) sq += samples[i] * samples[i]
    const rms = Math.sqrt(sq / Math.max(1, samples.length))
    // Keep empty auditorium silence completely un-boosted
    if (rms < noiseFloorRms * 1.8) return samples

    const gain = Math.min(5.0, Math.max(1.0, 0.1 / rms))
    const out = new Float32Array(samples.length)
    const knee = 0.75
    for (let i = 0; i < samples.length; i++) {
        let s = samples[i] * gain
        const abs = Math.abs(s)
        if (abs > knee) {
            s = Math.sign(s) * Math.min(0.96, knee + (abs - knee) / 6.0)
        }
        out[i] = s
    }
    return out
}

class STTProcessor extends AudioWorkletProcessor {
    buffer = new Float32Array(OUTPUT_SAMPLE_COUNT)
    pcm16 = new Int16Array(OUTPUT_SAMPLE_COUNT)
    index = 0
    sumSq = 0
    muted = false
    pulpitGain = false
    gainMax = 3.5
    gainFloor = 0.008
    smoothedGain = 1.0

    // Fallback anti-aliased resampler state when hardware/WASAPI ignores { sampleRate: 16000 }
    needsResample = sampleRate !== TARGET_SAMPLE_RATE
    stepRatio = sampleRate / TARGET_SAMPLE_RATE
    kernel = sampleRate !== TARGET_SAMPLE_RATE ? buildLowPassKernel(sampleRate, TARGET_SAMPLE_RATE) : null
    history = new Float32Array(FIR_HALF_TAPS * 2 + 128)
    historyLen = 0
    phase = 0

    constructor() {
        super()
        this.port.onmessage = (e) => {
            const msg = e.data || {}
            if (typeof msg.muted === "boolean") {
                this.muted = msg.muted
                if (this.muted) {
                    this.index = 0
                    this.sumSq = 0
                }
            }
            if (typeof msg.pulpitGain === "boolean") {
                this.pulpitGain = msg.pulpitGain
            }
            if (typeof msg.gainMax === "number") {
                this.gainMax = Math.max(1.0, Math.min(4.0, msg.gainMax))
            }
            if (typeof msg.gainFloor === "number") {
                this.gainFloor = Math.max(0.003, Math.min(0.05, msg.gainFloor))
            }
            if (msg.reset) {
                this.index = 0
                this.sumSq = 0
                this.historyLen = 0
                this.phase = 0
                this.smoothedGain = 1.0
                this.history.fill(0)
            }
        }
    }

    pushOutputSample(sample) {
        this.sumSq += sample * sample
        this.buffer[this.index++] = sample

        if (this.index >= OUTPUT_SAMPLE_COUNT) {
            let processed = this.buffer
            const rawRms = Math.sqrt(this.sumSq / OUTPUT_SAMPLE_COUNT)

            for (let i = 0; i < OUTPUT_SAMPLE_COUNT; i++) {
                const s = Math.max(-1, Math.min(1, processed[i]))
                this.pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
            }
            const rms = rawRms
            const level = Math.min(1.0, Math.round(rms * 4.5 * 100) / 100)

            const bytes = new Uint8Array(this.pcm16.buffer.slice(0))
            const f32 = new Float32Array(processed)
            this.port.postMessage({ buffer: bytes, f32, level, rms }, [bytes.buffer, f32.buffer])

            this.index = 0
            this.sumSq = 0
        }
    }

    process(inputs) {
        if (this.muted) return true
        const channelData = inputs[0]?.[0]
        if (!channelData) return true

        if (!this.needsResample) {
            // Fast 1:1 path when AudioContext runs natively at 16 kHz
            for (let i = 0; i < channelData.length; i++) {
                this.pushOutputSample(channelData[i])
            }
            return true
        }

        // Anti-aliased FIR + linear interpolation fallback for 44.1 / 48 kHz WASAPI drivers
        const neededLen = this.historyLen + channelData.length
        if (neededLen > this.history.length) {
            const grown = new Float32Array(neededLen + 128)
            grown.set(this.history.subarray(0, this.historyLen))
            this.history = grown
        }
        this.history.set(channelData, this.historyLen)
        this.historyLen = neededLen

        const kernel = this.kernel
        const kLen = kernel.length
        const limit = this.historyLen - FIR_HALF_TAPS - 1

        while (this.phase < limit) {
            const idx0 = Math.floor(this.phase)
            const frac = this.phase - idx0

            // Only apply FIR once we have full left context
            if (idx0 >= FIR_HALF_TAPS) {
                let s0 = 0
                let s1 = 0
                for (let k = 0; k < kLen; k++) {
                    const offset = idx0 - FIR_HALF_TAPS + k
                    const w = kernel[k]
                    s0 += this.history[offset] * w
                    s1 += this.history[offset + 1] * w
                }
                this.pushOutputSample(s0 + (s1 - s0) * frac)
            }
            this.phase += this.stepRatio
        }

        // Keep only the tail needed for next block's left-context
        const consume = Math.max(0, Math.floor(this.phase) - FIR_HALF_TAPS)
        if (consume > 0 && consume <= this.historyLen) {
            this.history.copyWithin(0, consume, this.historyLen)
            this.historyLen -= consume
            this.phase -= consume
        }

        return true
    }
}

registerProcessor("stt-processor", STTProcessor)

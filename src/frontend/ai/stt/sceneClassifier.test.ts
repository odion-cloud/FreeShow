import { describe, expect, it, vi } from "vitest"

vi.mock("../../utils/common", () => ({
    newToast: vi.fn()
}))

import { SanctuarySceneClassifier, computeSpectralSignals } from "./noiseAndScenePipeline"

function makeSineWave(freqHz: number, length = 512, sampleRate = 16000, amp = 0.2): Float32Array {
    const out = new Float32Array(length)
    for (let i = 0; i < length; i++) {
        out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate)
    }
    return out
}

function makeWhiteNoise(length = 512, amp = 0.2): Float32Array {
    const out = new Float32Array(length)
    let seed = 42
    for (let i = 0; i < length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0
        out[i] = ((seed / 0xffffffff) * 2 - 1) * amp
    }
    return out
}

describe("Sanctuary DSP & 4-state scene FSM", () => {
    it("computes bounded spectral flatness & higher harmonicity on tonal sine vs noise", () => {
        const sine = makeSineWave(200)
        const noise = makeWhiteNoise()

        const { signals: sineSig } = computeSpectralSignals(sine, null)
        const { signals: noiseSig } = computeSpectralSignals(noise, null)

        expect(sineSig.spectralFlatness).toBeGreaterThanOrEqual(0)
        expect(sineSig.spectralFlatness).toBeLessThanOrEqual(1)
        expect(sineSig.harmonicRatio).toBeGreaterThan(0.85)
        expect(noiseSig.spectralFlatness).toBeGreaterThan(sineSig.spectralFlatness)
        expect(noiseSig.harmonicRatio).toBeLessThan(0.4)
    })

    it("activates Worship Gate on sustained singing/choir YAMNet frames and clears on speech", () => {
        const fsm = new SanctuarySceneClassifier()
        const audio = makeSineWave(180, 512, 16000, 0.08)

        const hop1 = fsm.evaluateFrame(audio, [{ label: "Choir", index: 1, score: 0.72 }], { nowMs: 1000 })
        expect(hop1.scene).toBe("speech")

        const hop2 = fsm.evaluateFrame(audio, [{ label: "Singing", index: 2, score: 0.78 }], { nowMs: 1500 })
        expect(hop2.scene).toBe("worship")

        fsm.evaluateFrame(audio, [{ label: "Speech", index: 3, score: 0.85 }], { nowMs: 2000 })
        const backToSpeech = fsm.evaluateFrame(audio, [{ label: "Speech", index: 3, score: 0.88 }], { nowMs: 2500 })
        expect(backToSpeech.scene).toBe("speech")
    })

    it("triggers crowd_reaction briefly on sustained applause/Amen and auto-recovers after 1.5s", () => {
        const fsm = new SanctuarySceneClassifier()
        const audio = makeWhiteNoise(512, 0.1)

        fsm.evaluateFrame(audio, [{ label: "Applause", index: 4, score: 0.82 }], { nowMs: 4800 })
        const crowdEvent = fsm.evaluateFrame(audio, [{ label: "Applause", index: 4, score: 0.82 }], { nowMs: 5000 })
        expect(crowdEvent.scene).toBe("crowd_reaction")
        expect(crowdEvent.crowdTriggered).toBe(true)

        const stillHolding = fsm.evaluateFrame(audio, [{ label: "Speech", index: 3, score: 0.7 }], { nowMs: 5800 })
        expect(stillHolding.scene).toBe("crowd_reaction")

        const expired = fsm.evaluateFrame(audio, [{ label: "Speech", index: 3, score: 0.85 }], { nowMs: 6600 })
        expect(expired.scene).toBe("speech")
    })

    it("enters and exits Prayer Mode cleanly on opener and closer phrases", () => {
        const fsm = new SanctuarySceneClassifier()
        const prayerStart = fsm.evaluateTranscript("Let us bow our heads and pray together", 90, { nowMs: 10_000 })
        expect(prayerStart?.scene).toBe("prayer")

        const amenOnly = fsm.evaluateTranscript("Amen!", 90, { nowMs: 12_000 })
        expect(amenOnly?.scene).toBe("crowd_reaction")

        const prayerEnd = fsm.evaluateTranscript("In Jesus name we pray, you may be seated", 90, { nowMs: 15_000 })
        expect(prayerEnd?.scene).toBe("speech")

        const reopened = fsm.evaluateTranscript("Let us pray. Father, thank you.", 95, { nowMs: 18_000 })
        expect(reopened?.scene).toBe("prayer")
        const shortClose = fsm.evaluateTranscript("Receive our thanks in Jesus' name.", 95, { nowMs: 20_000 })
        expect(shortClose?.scene).toBe("speech")
    })

    it("detects congregation Amen bursts and rolling multi-utterance Prayer invocations", () => {
        const fsm = new SanctuarySceneClassifier()

        const multiAmen = fsm.evaluateTranscript("Amen! Amen, Hallelujah!", 92, { nowMs: 1_000 })
        expect(multiAmen?.scene).toBe("crowd_reaction")

        const u1 = fsm.evaluateTranscript("Father we lift our hearts", 90, { nowMs: 4_000 })
        expect(u1).toBeNull()
        const u2 = fsm.evaluateTranscript("Lord Jesus touch your people", 90, { nowMs: 8_000 })
        expect(u2?.scene).toBe("prayer")
    })

    it("detects sustained song/music in zero-download DSP mode via sliding harmonic window", () => {
        const fsm = new SanctuarySceneClassifier()
        const chordWave = makeSineWave(220, 512, 16000, 0.12)
        let lastEval = fsm.evaluateFrame(chordWave, null, { nowMs: 100 })
        for (let i = 1; i <= 42; i++) {
            lastEval = fsm.evaluateFrame(chordWave, null, { nowMs: 100 + i * 40 })
        }
        expect(lastEval.scene).toBe("worship")
    })
})

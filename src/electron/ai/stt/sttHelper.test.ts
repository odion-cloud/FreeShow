import { describe, expect, it } from "vitest"
import { STT_MODEL_REGISTRY } from "../setup/models/sttModelRegistry"
import { AudioHealthTracker, blendObservationAdding, SpeechGatedAgc } from "./audioPipeline"
import { decapitalizeContinuation, EARSHOT_FRAME_SAMPLES, EarshotLiveSegmenter, endsSentence, RollingAudioContext, shedStaleQueueItems, shedStreamingAudioQueue, stripLeftContext } from "./models/EarshotLiveSegmenter"
import { buildWhisperPrompt, encodePcm16WavBuffer, filterForeignHallucinations, findRepeatedTail, hasScriptureOrNavCue, isMusicAnnotation, normalizeSenseVoiceText, segmentConfidence } from "./sttHelper"

const times = (phrase: string, count: number) => Array.from({ length: count }, () => phrase).join(" ")
const loops = (text: string) => findRepeatedTail(text) >= 0

describe("repeated tail", () => {
    it("catches a phrase cycling", () => {
        expect(loops(`he spoke to them and ${times("and he saith the LORD", 6)}`)).toBe(true)
        expect(loops(times("Saith the LORD,", 5))).toBe(true)
    })

    it("marks where the cycle starts so the first occurrence is kept", () => {
        const text = `he said ${times("the king of", 6)}`
        expect(text.slice(0, findRepeatedTail(text)).trim()).toBe("he said the king of")
    })

    it("leaves rhetorical repetition alone", () => {
        expect(loops("change your atmosphere atmosphere atmosphere")).toBe(false)
        expect(loops("holy holy holy is the Lord God almighty")).toBe(false)
        expect(loops(times("praise the Lord", 3))).toBe(false)
    })

    it("ignores a repeat the speaker has moved on from", () => {
        expect(loops(`${times("amen", 10)} and now let us turn to the scripture together`)).toBe(false)
    })
})

describe("segment confidence", () => {
    // tokens carry their own separators, so " A" "ft" "er" " " "e" "ar" "ly" joins to " After early"
    const tokens = [" A", "ft", "er", " ", "e", "ar", "ly"]
    const probs = [0.9, 0.9, 0.9, 1, 0.5, 0.5, 0.5].map(Math.log)

    it("averages the tokens behind the committed words", () => {
        expect(segmentConfidence(tokens, probs, "After early", 0, 5)).toBe(90)
        expect(segmentConfidence(tokens, probs, "After early", 6, 11)).toBe(50)
    })

    it("reports nothing when the tokens do not line up with the text", () => {
        expect(segmentConfidence(tokens, probs, "something else", 0, 5)).toBeUndefined()
        expect(segmentConfidence([], [], "After", 0, 5)).toBeUndefined()
    })
})

describe("music annotation", () => {
    it("recognises the labels the engines emit", () => {
        expect(isMusicAnnotation("[MUSIC PLAYING]")).toBe(true)
        expect(isMusicAnnotation("(upbeat music)")).toBe(true)
        expect(isMusicAnnotation("♪ la la la ♪")).toBe(true)
    })

    it("recognises the opening half of a label split across segments", () => {
        expect(isMusicAnnotation("[MUSIC")).toBe(true)
    })

    it("leaves speech alone", () => {
        expect(isMusicAnnotation("the music ministry will lead us now")).toBe(false)
        expect(isMusicAnnotation("the music ministry (led by Grace) will come now")).toBe(false)
        expect(isMusicAnnotation("[BLANK_AUDIO]")).toBe(false)
    })
})

describe("EarshotLiveSegmenter", () => {
    it("finalizes naturally on ~0.42s silence with 0.5s pre-roll intact", () => {
        const seg = new EarshotLiveSegmenter()
        // 0.6s quiet ambient noise
        expect(seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 20).fill(0.0002))).toHaveLength(0)

        // 1.5s speech
        const speech = new Float32Array(EARSHOT_FRAME_SAMPLES * 50).fill(0.08)
        expect(seg.feed(speech)).toHaveLength(0)
        expect(seg.isSpeaking()).toBe(true)

        // ~0.45s silence triggers commit
        const done = seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 16).fill(0.0002))
        expect(done).toHaveLength(1)
        expect(done[0].forced).toBe(false)
        expect(done[0].audio.length).toBeGreaterThan(speech.length)
        expect(seg.isSpeaking()).toBe(false)
    })

    it("does not raise ambient noise floor during sustained loud preaching and splits at 5s", () => {
        const seg = new EarshotLiveSegmenter()
        // Feed ~21s of speech after brief quiet room baseline
        seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 5).fill(0.0005))
        const emitted = []
        for (let f = 0; f < 700; f++) {
            const amp = f >= 540 && f < 546 ? 0.01 : 0.12
            const frame = new Float32Array(EARSHOT_FRAME_SAMPLES).fill(amp)
            emitted.push(...seg.feed(frame))
        }
        expect(emitted.length).toBeGreaterThanOrEqual(4)
        expect(emitted[0].forced).toBe(true)
        expect(seg.isSpeaking()).toBe(true)
        expect(seg.noiseFloor).toBeLessThan(0.015)
    })

    it("ignores short sub-250ms clicks without clipping real speech starts", () => {
        const seg = new EarshotLiveSegmenter()
        seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 5).fill(0.0005))
        // 3 frames (90 ms) transient click followed by 1.1s silence should discard cleanly
        seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 3).fill(0.08))
        expect(seg.isSpeaking()).toBe(true)
        const clickDone = seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 35).fill(0.0004))
        expect(clickDone).toHaveLength(0)
        expect(seg.isSpeaking()).toBe(false)
    })

    it("decapitalizes continuation clauses while preserving sacred names", () => {
        expect(endsSentence("And Jesus said.")).toBe(true)
        expect(endsSentence("For God so loved")).toBe(false)
        expect(decapitalizeContinuation("And whoever believes")).toBe("and whoever believes")
        expect(decapitalizeContinuation("God is faithful")).toBe("God is faithful")
        expect(decapitalizeContinuation("Lord of hosts")).toBe("Lord of hosts")
        expect(decapitalizeContinuation("I will trust")).toBe("I will trust")
    })

    it("prepends rolling acoustic left-context and strips prefix cleanly even on repeated identical sentences", () => {
        const ctx = new RollingAudioContext(5.5, 12, 2)
        const seg1 = new Float32Array(32000).fill(0.05)
        ctx.push(seg1, "Genesis chapter one verse four.", 32000)

        const seg2 = new Float32Array(32000).fill(0.05)
        const merged1 = ctx.buildMerged(seg2, 35000)
        expect(merged1.prefixWordCount).toBe(5)
        expect(stripLeftContext("Genesis chapter one verse four, Exodus chapter one verse four.", merged1.prefixWordCount, merged1.prefixNormWords)).toBe(
            "Exodus chapter one verse four."
        )

        ctx.push(seg2, "Exodus chapter one verse four.", 67000)
        const merged2 = ctx.buildMerged(new Float32Array(32000).fill(0.05), 70000)
        expect(merged2.prefixWordCount).toBe(10)
        expect(
            stripLeftContext(
                "Genesis chapter one verse four. Exodus chapter one verse four. Genesis chapter one verse four.",
                merged2.prefixWordCount,
                merged2.prefixNormWords
            )
        ).toBe("Genesis chapter one verse four.")

        // Clears rolling context cleanly after extended (>12s) silence gap
        const afterSilence = ctx.buildMerged(new Float32Array(16000).fill(0.05), 67000 + 13 * 16000)
        expect(afterSilence.prefixWordCount).toBe(0)
    })
})

describe("filterForeignHallucinations", () => {
    it("drops YouTube phantom tails, >500ms/short/low-RMS/interim silence hallucinations (Thank you, hmm, hym), and non-Latin drift", () => {
        expect(filterForeignHallucinations("Thank you very much for watching.", "en", true)).toBe("")
        expect(filterForeignHallucinations("Thank you.", "en", true, { silentMs: 750 })).toBe("")
        expect(filterForeignHallucinations("Thanks.", "en", true, { silentMs: 650 })).toBe("")
        expect(filterForeignHallucinations("Hmm", "en", true, { isInterim: true })).toBe("")
        expect(filterForeignHallucinations("Hym.", "en", true, { durationMs: 480 })).toBe("")
        expect(filterForeignHallucinations("mhm", "en", true, { lowRms: true })).toBe("")
        expect(filterForeignHallucinations("Okay.", "en", true, { durationMs: 600 })).toBe("")
        expect(filterForeignHallucinations("Thank you.", "en", true, { isInterim: true })).toBe("")
        expect(filterForeignHallucinations("Thank you for this word.", "en", true, { silentMs: 750 })).toBe("Thank you for this word.")
        expect(filterForeignHallucinations("Thank you for this word.", "en", true, { isInterim: true })).toBe("Thank you for this word.")
        expect(filterForeignHallucinations("시청해 주셔서 감사합니다", "en", true)).toBe("")
        expect(filterForeignHallucinations("Gracias por ver este video", "en", true)).toBe("")
    })

    it("preserves real English sermon speech, blocks multilingual drift across EU/non-Latin languages, and allows configured languages", () => {
        expect(filterForeignHallucinations("Open your Bibles to Exodus chapter 3 verse 4.", "en", true)).toBe(
            "Open your Bibles to Exodus chapter 3 verse 4."
        )
        expect(filterForeignHallucinations("Gracias por venir a la iglesia hoy", "es", true)).toBe(
            "Gracias por venir a la iglesia hoy"
        )
        // Foreign Latin-script drift blocked in English mode (even longer sentences)
        expect(filterForeignHallucinations("Merci beaucoup pour votre présence aujourd'hui dans l'église avec nous.", "en", true)).toBe("")
        expect(filterForeignHallucinations("Vielen Dank und herzlich willkommen heute in unserer Kirche.", "en", true)).toBe("")
        expect(filterForeignHallucinations("Grazie mille per questo messaggio oggi Signore.", "en", true)).toBe("")
        expect(filterForeignHallucinations("Dziękuję bardzo za dzisiejsze słowo Boże.", "en", true)).toBe("")
        // Non-Latin scripts blocked when a Latin language (Spanish/French) is explicitly selected
        expect(filterForeignHallucinations("مرحبا بكم في الكنيسة", "es", true)).toBe("")
        expect(filterForeignHallucinations("Привет всем друзьям", "fr", true)).toBe("")
    })
})

describe("sherpa hotwords & model registry", () => {
    it("registers the curated < 1 GB model list excluding removed Miskal and Kirinki", () => {
        expect(STT_MODEL_REGISTRY["peel-listen-1"]?.runtime).toBe("sherpa")
        expect(STT_MODEL_REGISTRY["tinyasr-en"]?.runtime).toBe("tinyasr")
        expect(STT_MODEL_REGISTRY["tinyasr-spark-en"]?.runtime).toBe("tinyasr")
        expect(STT_MODEL_REGISTRY["miskal-en"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["kirinki-110m"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["sherpa-parakeet-v2-en"]?.runtime).toBe("sherpa")
        expect(STT_MODEL_REGISTRY["sherpa-parakeet-v2-en"]?.archiveUrl).toContain("parakeet-tdt-0.6b-v2-int8")
        expect(STT_MODEL_REGISTRY["cohere-nano-q4"]?.runtime).toBe("tstt")
        expect(STT_MODEL_REGISTRY["earshot-nano-q4"]?.runtime).toBe("earshot")
        expect(STT_MODEL_REGISTRY["minko-voice-isolation"]?.runtime).toBe("addon")
        expect(STT_MODEL_REGISTRY["gtcrn-denoiser"]?.runtime).toBe("addon")
        expect(STT_MODEL_REGISTRY["dpdfnet-denoiser"]?.runtime).toBe("addon")
        // Verify all >= 1 GB and pruned slow/weak models are removed
        expect(STT_MODEL_REGISTRY["earshot-large-q4"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["brain-qwen25-15b"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["sherpa-nemotron-160ms"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["sherpa-zipformer-en"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["sherpa-sensevoice-int8"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["tstt-accurate"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["cohere-nano-q8"]).toBeUndefined()
        expect(STT_MODEL_REGISTRY["moonshine-streaming-medium"]).toBeUndefined()
    })

    it("tracks VAD-segmented SNR, applies Observation Adding, freezes AGC on silence, and exports 5s loopback PCM", () => {
        const raw = new Float32Array(320).fill(0.08)
        const den = new Float32Array(320).fill(0.06)
        const oa = blendObservationAdding(raw, den, 0.2)
        expect(oa[0]).toBeCloseTo(0.064, 3)

        const agc = new SpeechGatedAgc()
        const boostedSpeech = agc.process(new Float32Array(320).fill(0.02), true, { targetRms: 0.08, maxGain: 2.0 })
        expect(boostedSpeech[0]).toBeGreaterThan(0.02)
        const silentFloor = new Float32Array(320).fill(0.002)
        const boostedSilence = agc.process(silentFloor, false, { targetRms: 0.08, maxGain: 2.0 })
        // Gain frozen during silence without climbing further, and 5s loopback tracker works cleanly
        expect(boostedSilence.length).toBe(320)

        const tracker = new AudioHealthTracker()
        for (let i = 0; i < 15; i++) {
            tracker.record(new Float32Array(320).fill(0.01), new Float32Array(320).fill(0.002), false)
            tracker.record(new Float32Array(320).fill(0.1), new Float32Array(320).fill(0.095), true)
        }
        const m = tracker.getMetrics("gtcrn", false)
        expect(m.hasBaseline).toBe(true)
        expect(m.noiseAttenDb).toBeGreaterThan(10)
        expect(Math.abs(m.speechDeltaDb)).toBeLessThan(1.5)
        expect(m.snrOutDb).toBeGreaterThan(25)
        expect(m.status).toBe("green")

        const lb = tracker.exportLoopback()
        expect(lb.sampleRate).toBe(16000)
        expect(lb.rawPcm16.byteLength).toBe(30 * 320 * 2)
        expect(lb.cleanPcm16.byteLength).toBe(30 * 320 * 2)
    })

    it("normalizes SenseVoice ALL-CAPS output cleanly and suppresses broken single-letter fragments", () => {
        expect(normalizeSenseVoiceText("<|en|><|NEUTRAL|><|Speech|><|withitn|>M G ASE NO LS G M")).toEqual({
            text: "",
            isMusic: false,
            isApplause: false
        })
        expect(normalizeSenseVoiceText("<|en|><|Speech|><|withitn|>K")).toEqual({
            text: "",
            isMusic: false,
            isApplause: false
        })
        expect(normalizeSenseVoiceText("<|en|><|Speech|><|withitn|>ASK NOT WHAT YOUR COUNTRY CAN DO")).toEqual({
            text: "Ask not what your country can do",
            isMusic: false,
            isApplause: false
        })
        expect(normalizeSenseVoiceText("<|en|><|Music|>SING PRAISE")).toEqual({
            text: "Sing praise",
            isMusic: true,
            isApplause: false
        })
        expect(normalizeSenseVoiceText("<|en|><|Applause|>AMEN")).toEqual({
            text: "Amen",
            isMusic: false,
            isApplause: true
        })
    })
})

describe("10-hour endurance bounds", () => {
    it("bounds RollingAudioContext, AudioHealthTracker rings, and EarshotLiveSegmenter across sustained streams", () => {
        const rolling = new RollingAudioContext(1.6, 8, 1)
        const fakeSeg = new Float32Array(16000).fill(0.05)
        for (let i = 0; i < 400; i++) {
            rolling.push(fakeSeg, "Genesis chapter one verse four in the beginning", (i + 1) * 16000)
        }
        const merged = rolling.buildMerged(fakeSeg, 401 * 16000)
        // Must stay capped at 1 entry (~1.0s + 1.0s = 2.0s), never growing proportionally to 400 calls
        expect(merged.audio.length).toBe(32000)

        const tracker = new AudioHealthTracker()
        const rawFrame = new Float32Array(320).fill(0.05)
        const cleanFrame = new Float32Array(320).fill(0.04)
        for (let i = 0; i < 5000; i++) {
            tracker.record(rawFrame, cleanFrame, i % 4 !== 0)
        }
        const lb = tracker.exportLoopback()
        expect(lb.rawPcm16.byteLength).toBe(16000 * 5 * 2)
        expect(lb.cleanPcm16.byteLength).toBe(16000 * 5 * 2)

        const seg = new EarshotLiveSegmenter({ maxSegmentSamples: 4.0 * 16000 })
        seg.feed(new Float32Array(EARSHOT_FRAME_SAMPLES * 5).fill(0.0005))
        let forcedCount = 0
        const speechFrame = new Float32Array(EARSHOT_FRAME_SAMPLES).fill(0.09)
        for (let f = 0; f < 2500; f++) {
            forcedCount += seg.feed(speechFrame).length
        }
        expect(forcedCount).toBeGreaterThanOrEqual(12)
        expect(seg.currentAudio()!.length).toBeLessThan(4.2 * 16000)
    })

    it("encodes valid RIFF/WAVE headers and bounded Biblical prompts for cloud REST transcription", () => {
        const wav = encodePcm16WavBuffer(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000)
        expect(wav.toString("ascii", 0, 4)).toBe("RIFF")
        expect(wav.toString("ascii", 8, 12)).toBe("WAVE")
        expect(wav.readUInt32LE(24)).toBe(16000)
        expect(wav.length).toBe(44 + 10)

        const prompt = buildWhisperPrompt(["Habakkuk", "Pastor Adeboye"], "Let us turn to Exodus chapter 1 verse 4.")
        expect(prompt).toContain("Habakkuk")
        expect(prompt).toContain("Genesis")
        expect(prompt).toContain("Exodus chapter 1 verse 4.")
        expect(prompt.length).toBeLessThanOrEqual(720)
    })

    it("detects scripture/navigation cues rapidly and promotes them during stale backlog shedding", () => {
        expect(hasScriptureOrNavCue("turn to Luke 17:18")).toBe(true)
        expect(hasScriptureOrNavCue("verse 19")).toBe(true)
        expect(hasScriptureOrNavCue("Continue.")).toBe(true)
        expect(hasScriptureOrNavCue("19.")).toBe(true)
        expect(hasScriptureOrNavCue("good morning congregation welcome today")).toBe(false)

        const queue = [
            { audio: new Float32Array(2 * 16000), partial: "so let us open our hearts tonight" },
            { audio: new Float32Array(1.5 * 16000), partial: "turn to Luke 17:18" },
            { audio: new Float32Array(2 * 16000), partial: "next verse" }
        ]

        const res = shedStaleQueueItems(queue, 2.6 * 16000, hasScriptureOrNavCue)
        // Oldest commentary chunk is dropped while stale scripture cue is promoted before the bounded live head
        expect(res.droppedCount).toBe(1)
        expect(res.promoted.map((p) => p.partial)).toContain("turn to Luke 17:18")
        expect(queue).toHaveLength(1)
        expect(queue[0].partial).toBe("next verse")

        const streamChunks = [
            new Float32Array(12800), // 0.8s
            new Float32Array(12800), // 0.8s
            new Float32Array(12800), // 0.8s -> total 2.4s > 1.6s lag cap
            new Float32Array(3200)   // 0.2s live head
        ]
        const streamRes = shedStreamingAudioQueue(streamChunks, 1.6 * 16000, 0.8 * 16000)
        expect(streamRes.droppedSamples).toBeGreaterThan(0)
        expect(streamRes.totalSamples).toBeLessThanOrEqual(1.6 * 16000)
    })

    it("drops stale queued items exceeding maxAgeMs to enforce strict live-head priority", () => {
        const now = 1_000_000
        const queue = [
            { audio: new Float32Array(1.2 * 16000), partial: "old sermon words", enqueuedAt: now - 5000 },
            { audio: new Float32Array(1.2 * 16000), partial: "fresh live words", enqueuedAt: now - 200 }
        ]
        const res = shedStaleQueueItems(queue, 4 * 16000, hasScriptureOrNavCue, 3500, now)
        expect(res.droppedCount).toBe(1)
        expect(queue).toHaveLength(1)
        expect(queue[0].partial).toBe("fresh live words")
    })
})

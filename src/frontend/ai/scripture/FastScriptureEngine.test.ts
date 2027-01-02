import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resolveAudioCaptureSources, resolveIgnoreInternalAudio, SttTelemetry } from "../stt/sttTelemetry"
import type { BibleCacheData } from "./BibleCacheManager"
import { BibleSearchDetector, matchUpcomingVerseFromCache } from "./BibleSearchDetector"
import { evaluateAutoPlayPolicy, extractSpeculativeBookChapterHint, FastScriptureEngine, splitRangeForInitialDisplay, type FastScriptureDecision } from "./FastScriptureEngine"
import { normalizeMishearings, normalizeMishearingsForReference } from "./mishearings"
import { disambiguateReferenceCollision, resetBookPriors, resolveCanonicalBoundsCollision } from "./collisionResolver"
import { ensureCmuDictLoaded, repairAccentedBookAndVerseSlots } from "./phoneticAligner"
import { correctTheologicalTerms } from "./phoneticCorrector"

function createPhase1TestCache(): BibleCacheData {
    const referenceIndex = new Map<string, { bookName: string; chapterNumber: number; startVerseId: number; verseCount: number }>([
        ["john 3", { bookName: "John", chapterNumber: 3, startVerseId: 0, verseCount: 36 }],
        ["john 11", { bookName: "John", chapterNumber: 11, startVerseId: 36, verseCount: 57 }],
        ["psalms 1", { bookName: "Psalms", chapterNumber: 1, startVerseId: 93, verseCount: 6 }],
        ["psalms 11", { bookName: "Psalms", chapterNumber: 11, startVerseId: 99, verseCount: 7 }],
        ["psalms 20", { bookName: "Psalms", chapterNumber: 20, startVerseId: 106, verseCount: 9 }],
        ["psalms 23", { bookName: "Psalms", chapterNumber: 23, startVerseId: 115, verseCount: 6 }],
        ["psalms 119", { bookName: "Psalms", chapterNumber: 119, startVerseId: 121, verseCount: 176 }],
        ["psalms 150", { bookName: "Psalms", chapterNumber: 150, startVerseId: 297, verseCount: 6 }],
        ["romans 5", { bookName: "Romans", chapterNumber: 5, startVerseId: 303, verseCount: 21 }],
        ["romans 8", { bookName: "Romans", chapterNumber: 8, startVerseId: 324, verseCount: 39 }],
        ["exodus 1", { bookName: "Exodus", chapterNumber: 1, startVerseId: 341, verseCount: 22 }],
        ["exodus 3", { bookName: "Exodus", chapterNumber: 3, startVerseId: 363, verseCount: 22 }],
        ["exodus 4", { bookName: "Exodus", chapterNumber: 4, startVerseId: 385, verseCount: 31 }],
        ["isaiah 4", { bookName: "Isaiah", chapterNumber: 4, startVerseId: 416, verseCount: 6 }],
        ["isaiah 46", { bookName: "Isaiah", chapterNumber: 46, startVerseId: 422, verseCount: 13 }],
        ["luke 9", { bookName: "Luke", chapterNumber: 9, startVerseId: 435, verseCount: 62 }],
        ["numbers 3", { bookName: "Numbers", chapterNumber: 3, startVerseId: 497, verseCount: 51 }],
        ["john 1", { bookName: "John", chapterNumber: 1, startVerseId: 548, verseCount: 51 }],
        ["john 2", { bookName: "John", chapterNumber: 2, startVerseId: 599, verseCount: 25 }],
        ["john 5", { bookName: "John", chapterNumber: 5, startVerseId: 624, verseCount: 47 }],
        ["matthew 1", { bookName: "Matthew", chapterNumber: 1, startVerseId: 671, verseCount: 25 }],
        ["matthew 4", { bookName: "Matthew", chapterNumber: 4, startVerseId: 696, verseCount: 25 }]
    ])

    const bookNames = ["John", "Psalms", "Romans", "Exodus", "Isaiah", "Luke", "Numbers", "Matthew"]

    return {
        versePool: ["John 3:16", "Romans 5:2"],
        verseToIdMap: new Map([
            ["john 3:16", 0],
            ["romans 5:2", 1]
        ]),
        referenceIndex,
        vocabPool: [],
        vocabToIdMap: new Map(),
        wordIdf: new Float32Array(),
        wordPostingsOffsets: new Uint32Array(),
        wordPostings: new Uint32Array(),
        verseTokensOffsets: new Uint32Array(),
        verseTokens: new Uint32Array(),
        bookNames,
        refRegex: /\b(John|Psalms?|Romans|Exodus|Isaiah|Luke|Numbers|Matthew)\s+(\d+)(?:[:.](\d+)(?:-(\d+))?)?\b/giu,
        totalVerses: 410
    }
}

describe("Two-Stream Normalization & Synchronous Search", () => {
    it('preserves "for" in prose while fixing "for" -> "four" in reference slots only', () => {
        expect(normalizeMishearings("for God so loved the world")).toBe("for god so loved the world")
        expect(normalizeMishearings("for I know the plans I have for you")).toBe("for i know the plans i have for you")

        expect(normalizeMishearingsForReference("Isaiah chapter for verse two")).toBe("isaiah chapter four verse two")
        expect(normalizeMishearingsForReference("John chapter 3 verse for")).toBe("john chapter 3 verse four")
        expect(normalizeMishearingsForReference("for verse 2")).toBe("four verse 2")
        expect(normalizeMishearingsForReference("for God so loved the world")).toBe("for god so loved the world")
    })

    it("returns explicit references synchronously before slow content scanning", async () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        let contentScanCalled = false
        detector.findContentMatch = async () => {
            contentScanCalled = true
            return null
        }

        const result = await detector.search("turn to romans 8 verse 28 right now", "")
        expect(result?.content).toBe("Romans 8:28")
        expect(contentScanCalled).toBe(false)
    })
})

describe("FastScriptureEngine Timestamped Partial Replay & Safety Guards", () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it("dedups relative commands with stable utteranceId regardless of partial word revisions", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        const stream: Array<{ t: number; text: string; isFinal: boolean }> = [
            { t: 0, text: "next verse", isFinal: false },
            { t: 90, text: "next verse please", isFinal: false },
            { t: 180, text: "next verse please amen", isFinal: true }
        ]

        let cursor = 0
        for (const frame of stream) {
            vi.advanceTimersByTime(frame.t - cursor)
            cursor = frame.t
            engine.process({
                rawText: frame.text,
                utteranceId: "utt-10",
                isFinal: frame.isFinal,
                currentlyOutputted: "John 3:16",
                detector,
                cacheData: cache,
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
        }

        expect(commits).toHaveLength(1)
        expect(commits[0].match.content).toBe("John 3:17")
        expect(commits[0].consumedKey).toBe("utt-10::next_verse::0")
        expect(commits[0].isContextual).toBe(true)

        // New utterance cleanly permits a subsequent "next verse"
        engine.process({
            rawText: "next verse",
            utteranceId: "utt-11",
            isFinal: true,
            currentlyOutputted: "John 3:17",
            detector,
            cacheData: cache,
            settleMs: 220,
            onCommit: (d) => commits.push(d)
        })
        expect(commits).toHaveLength(2)
        expect(commits[1].match.content).toBe("John 3:18")
    })

    it("holds 220ms chapter/verse/decade settle across streaming partials with zero premature flash", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        const runFrame = (deltaMs: number, text: string, utteranceId: string, isFinal = false) => {
            vi.advanceTimersByTime(deltaMs)
            engine.process({
                rawText: text,
                utteranceId,
                isFinal,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
        }

        // Psalm 1 -> 11 -> 119 -> followed by non-digit speech flushes at 0ms without intermediate flashes
        runFrame(0, "psalm 1", "utt-p1")
        runFrame(90, "psalm 11", "utt-p1")
        runFrame(90, "psalm 119 verse 1 right now", "utt-p1")
        expect(commits).toHaveLength(1)
        expect(commits[0].match.content).toBe("Psalms 119:1")

        // John 3:1 -> 3:16 (no 3:1 flash!)
        runFrame(50, "turn to john 3:1", "utt-j1")
        expect(commits).toHaveLength(1)
        runFrame(100, "turn to john 3:16", "utt-j1")
        expect(commits).toHaveLength(2)
        expect(commits[1].match.content).toBe("John 3:16")

        // Decade stem: Psalm 20 -> Psalm 23 -> pause 230ms commits cleanly
        runFrame(50, "turn to psalm 20", "utt-p2")
        expect(commits).toHaveLength(2)
        runFrame(110, "turn to psalm 23", "utt-p2")
        vi.advanceTimersByTime(230)
        expect(commits).toHaveLength(3)
        expect(commits[2].match.content).toBe("Psalms 23:1")
    })

    it("commits cleanly when the 220ms settle timer expires even if only 1 partial arrived", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        engine.process({
            rawText: "turn to john 3:1",
            utteranceId: "utt-single",
            isFinal: false,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 220,
            onCommit: (d) => commits.push(d)
        })

        expect(commits).toHaveLength(0)
        vi.advanceTimersByTime(225)
        expect(commits).toHaveLength(1)
        expect(commits[0].match.content).toBe("John 3:1")
        expect(commits[0].settledByTimer).toBe(true)
    })

    it('coalesces multi-command utterance ("verse 1, go back to verse romance 5 ver 2") cleanly without flashing verse 1', () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        engine.process({
            rawText: "verse 1",
            utteranceId: "utt-multi",
            isFinal: false,
            currentlyOutputted: "John 3:16",
            detector,
            cacheData: cache,
            settleMs: 220,
            onCommit: (d) => commits.push(d)
        })
        expect(commits).toHaveLength(0)

        vi.advanceTimersByTime(100)
        engine.process({
            rawText: "verse 1, go back to verse romance 5 ver 2",
            utteranceId: "utt-multi",
            isFinal: false,
            currentlyOutputted: "John 3:16",
            detector,
            cacheData: cache,
            settleMs: 220,
            onCommit: (d) => commits.push(d)
        })
        vi.advanceTimersByTime(225)

        expect(commits).toHaveLength(1)
        expect(commits[0].match.content).toBe("Romans 5:2")
        expect(commits[0].bypassCooldown).toBe(true)
        expect(commits[0].isContextual).toBe(false)
    })

    it("rejects bare numbers and unanchored commentary phrases in prose", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        const proseSamples = [
            "God has three things for us and five years from now",
            "In verse 3 Paul explains why suffering happens",
            "let me go back and explain what that meant",
            "we need 3 things to grow today"
        ]

        proseSamples.forEach((rawText, idx) => {
            engine.process({
                rawText,
                utteranceId: `utt-prose-${idx}`,
                isFinal: true,
                currentlyOutputted: "John 3:2",
                detector,
                cacheData: cache,
                referenceHistory: ["Romans 5:2", "John 3:2"],
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
        })

        expect(commits).toHaveLength(0)
    })

    it("tracks Phase 0 latency hops cleanly in SttTelemetry", () => {
        SttTelemetry.reset()
        SttTelemetry.setEngine("deepgram-nova-3")
        SttTelemetry.recordMicAudioFrame(true, 1000)
        const utt = SttTelemetry.nextOrCurrentUtteranceId(false, 1180)
        SttTelemetry.recordPartialReceived(utt, { emittedAt: 1176, partialRecvAt: 1180, isFinal: false })
        SttTelemetry.recordDetection(utt, { trackerStartAt: 10.0, trackerDoneAt: 11.4, matchedRef: "Romans 8:28", matchedKind: "explicit_ref", settleMs: 0 })
        SttTelemetry.recordProjected(utt, "Romans 8:28", 1185)

        const summary = SttTelemetry.getSummary()
        expect(summary.sampleCount).toBe(1)
        expect(summary.medianIpcMs).toBe(4)
        expect(summary.medianDetectorMs).toBe(1.4)
        expect(summary.medianEndToEndFromPartialMs).toBe(5)
    })

    it("auto-displays Scripture 1 -> Scripture 2 -> verse 2 -> Scripture 3 back-to-back even at highest threshold", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const recentAutoRefs = new Map<string, number>()
        const history: string[] = []
        const projected: string[] = []
        let currentlyOutputted: string | null = null

        const settingsDefault = { confidence: "highest" as const } // autoPresentContextual defaults ON!

        const handleInput = (rawText: string, utteranceId: string, nowMs: number, settings = settingsDefault) => {
            engine.process({
                rawText,
                utteranceId,
                isFinal: true,
                currentlyOutputted,
                detector,
                cacheData: cache,
                referenceHistory: history,
                settleMs: 0,
                onCommit: (decision) => {
                    const ok = evaluateAutoPlayPolicy(decision.match, settings, {
                        isContextual: decision.isContextual,
                        bypassCooldown: decision.bypassCooldown,
                        nowMs
                    }, recentAutoRefs, "kjv", 15000)
                    if (ok) {
                        currentlyOutputted = decision.match.content
                        recentAutoRefs.set(`kjv::${decision.match.content.toLowerCase()}`, nowMs)
                        history.push(decision.match.content)
                        projected.push(decision.match.content)
                    }
                }
            })
        }

        // Scripture 1 -> Scripture 2 -> "verse 2" -> Scripture 3
        handleInput("Turn to John 3:16", "utt-a", 1000)
        handleInput("Now open Exodus 3:4", "utt-b", 2500)
        handleInput("Read verse 2", "utt-c", 4000)
        handleInput("Go to Romans 8:28", "utt-d", 5500)

        expect(projected).toEqual(["John 3:16", "Exodus 3:4", "Exodus 3:2", "Romans 8:28"])

        // When user explicitly turns Armed preview on (autoPresentContextual: false), "verse 2" queues instead
        handleInput("verse 5", "utt-e", 7000, { confidence: "highest" as const, autoPresentContextual: false } as any)
        expect(projected).toEqual(["John 3:16", "Exodus 3:4", "Exodus 3:2", "Romans 8:28"])
    })

    it("resolves ignoreInternalAudio defaults (true for mic/room, false for soundboard) and VAD silence window", () => {
        expect(resolveIgnoreInternalAudio({ inputProfile: "mic" })).toBe(true)
        expect(resolveIgnoreInternalAudio({ inputProfile: "room" })).toBe(true)
        expect(resolveIgnoreInternalAudio({ inputProfile: "soundboard" })).toBe(false)
        expect(resolveIgnoreInternalAudio({ inputProfile: "soundboard", ignoreInternalAudio: true })).toBe(true)

        SttTelemetry.reset()
        SttTelemetry.recordVadState(true, true, 1000)
        expect(SttTelemetry.getSilenceDurationMs(1200)).toBe(0)
        SttTelemetry.recordVadState(false, true, 1200)
        expect(SttTelemetry.getSilenceDurationMs(1800)).toBe(800)
    })

    it("recovers references split across ASR breath pauses or duplicate chapter stutters", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()
        const commits: string[] = []

        const feed = (rawText: string, utteranceId: string) => {
            engine.process({
                rawText,
                utteranceId,
                isFinal: true,
                currentlyOutputted: commits[commits.length - 1] || null,
                detector,
                cacheData: cache,
                referenceHistory: [...commits],
                settleMs: 0,
                onCommit: (d) => commits.push(d.match.content)
            })
        }

        feed("Open your Bibles to John chapter 3.", "utt-split-1")
        feed("3 verse 16.", "utt-split-2")
        feed("For God so loved the world. Now turn to Exodus", "utt-split-3")
        feed("Chapter four verse five.", "utt-split-4")
        feed("Now go back to Romans chapter 5. 5 verse 2.", "utt-split-5")

        expect(commits).toEqual(["John 3:1", "John 3:16", "Exodus 4:5", "Romans 5:2"])
    })

    it("resolves Exodus 4:5 across ASR mishearings and auto-presents content matches at highest threshold", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()

        for (const phrase of [
            "Turn to exodus chapter 4 verse 5",
            "Read exudos chapter for verse five",
            "Open esodo chapter four verse 5"
        ]) {
            const commits: string[] = []
            engine.reset()
            engine.process({
                rawText: phrase,
                utteranceId: "utt-ex",
                isFinal: true,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 0,
                onCommit: (d) => commits.push(d.match.content)
            })
            expect(commits).toEqual(["Exodus 4:5"])
        }

        // Content/word matches >= 85% auto-present at "highest" rather than stalling in Detection Queue
        expect(
            evaluateAutoPlayPolicy(
                { type: "scripture", content: "Psalms 23:1", confidence: 86, scriptureMatchType: "content" },
                { confidence: "highest" }
            )
        ).toBe(true)

        // Independent microphone & device sound capture toggles
        expect(resolveAudioCaptureSources({})).toEqual({ recordMic: true, recordSystemAudio: false, ignoreInternalAudio: true })
        expect(resolveAudioCaptureSources({ recordMicrophone: false, recordSystemAudio: true })).toEqual({
            recordMic: false,
            recordSystemAudio: true,
            ignoreInternalAudio: true
        })
        expect(resolveAudioCaptureSources({ recordMicrophone: true, recordSystemAudio: true })).toEqual({
            recordMic: true,
            recordSystemAudio: true,
            ignoreInternalAudio: true
        })
    })

    it("parses Luke 9:1-2 across spoken/punctuated variants and auto-presents cued chapter announcements", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()

        for (const phrase of [
            "Luke 9 1 and 2",
            "Luke 9, 1 and 2",
            "Luke chapter 9 verse 1 and 2",
            "Luke nine one and two",
            "look 9 1 and 2"
        ]) {
            const commits: string[] = []
            engine.reset()
            engine.process({
                rawText: phrase,
                utteranceId: "utt-lk",
                isFinal: true,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 0,
                onCommit: (d) => commits.push(d.match.content)
            })
            expect(commits).toEqual(["Luke 9:1-2"])
        }

        // Cross-segment split: "Turn to Luke 9" followed by "1 and 2"
        const splitCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "Turn to Luke 9.",
            utteranceId: "utt-lk-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => splitCommits.push(d.match.content)
        })
        engine.process({
            rawText: "1 and 2",
            utteranceId: "utt-lk-2",
            isFinal: true,
            currentlyOutputted: "Luke 9:1",
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => splitCommits.push(d.match.content)
        })
        expect(splitCommits).toEqual(["Luke 9:1", "Luke 9:1-2"])

        // Cued chapter references like "Turn to Numbers chapter 3" auto-present cleanly even at "highest"
        const chapDecisions: FastScriptureDecision[] = []
        engine.reset()
        engine.process({
            rawText: "Turn to Numbers chapter 3",
            utteranceId: "utt-num",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => chapDecisions.push(d)
        })
        expect(chapDecisions[0]?.match.content).toBe("Numbers 3:1")
        expect(chapDecisions[0]?.match.confidence).toBeGreaterThanOrEqual(96)
        expect(evaluateAutoPlayPolicy(chapDecisions[0].match, { confidence: "highest" })).toBe(true)
        expect(evaluateAutoPlayPolicy(chapDecisions[0].match, { confidence: "high" })).toBe(true)
    })

    it("resolves natural conversational intents, vest->verse ASR mishearing, and presents verse 1 first for ranges", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()

        // Ranges display starting verse first so verses are never compressed onto one slide
        expect(splitRangeForInitialDisplay("John 5:1-2")).toEqual({ displayRef: "John 5:1", rangeEnd: 2 })
        expect(splitRangeForInitialDisplay("John 5:3")).toEqual({ displayRef: "John 5:3" })

        // Exact real-world transcript: "Hello John Chapter five verse one to two Give me vest three"
        const exactLogCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "Hello John Chapter five verse one to two Give me vest three",
            utteranceId: "utt-john5",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => exactLogCommits.push(d.match.content)
        })
        expect(exactLogCommits).toEqual(["John 5:3"])

        // Conversational natural language phrasings (not rigid ^command templates)
        for (const phrase of [
            "Give me vest three",
            "Can you pull up verse 3 for me please?",
            "Let's drop down to the third verse",
            "What does verse 3 say right there?",
            "Move on down to verse 3"
        ]) {
            const commits: string[] = []
            engine.reset()
            engine.process({
                rawText: phrase,
                utteranceId: "utt-conv",
                isFinal: true,
                currentlyOutputted: "John 5:1",
                detector,
                cacheData: cache,
                settleMs: 0,
                onCommit: (d) => commits.push(d.match.content)
            })
            expect(commits).toEqual(["John 5:3"])
        }

        // Next-one conversational progression & negative prose guards
        const nextCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "Go to the next one please",
            utteranceId: "utt-next",
            isFinal: true,
            currentlyOutputted: "John 5:3",
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => nextCommits.push(d.match.content)
        })
        expect(nextCommits).toEqual(["John 5:4"])

        // Analytical prose & non-scripture "vest" remain protected
        expect(normalizeMishearingsForReference("I wear a nice vest today")).toBe("i wear a nice vest today")
        const proseCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "Paul wrote in verse 3 about suffering",
            utteranceId: "utt-prose",
            isFinal: true,
            currentlyOutputted: "John 5:1",
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => proseCommits.push(d.match.content)
        })
        expect(proseCommits).toEqual([])

        // Contextual chapter navigation ("go to chapter 2", "go back to chapter 1", "go to chapter 5") at highest threshold
        for (const [phrase, expectedRef] of [
            ["Go back to chapter 1", "John 1:1"],
            ["go to chapter 2", "John 2:1"],
            ["Go to chapter five", "John 5:1"]
        ] as const) {
            const chapDecisions: FastScriptureDecision[] = []
            engine.reset()
            engine.process({
                rawText: phrase,
                utteranceId: `utt-cn-${expectedRef}`,
                isFinal: true,
                currentlyOutputted: "John 3:16",
                detector,
                cacheData: cache,
                settleMs: 0,
                onCommit: (d) => chapDecisions.push(d)
            })
            expect(chapDecisions[0]?.match.content).toBe(expectedRef)
            expect(chapDecisions[0]?.match.confidence).toBe(96)
            expect(evaluateAutoPlayPolicy(chapDecisions[0].match, { confidence: "highest" })).toBe(true)
        }

        // Exact noisy multi-chapter transcript:
        // "hello hello John shouta five is one to two vest two Go back to shopter one go to shop tatto verse three Go to chapter five"
        const noisyChainCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "hello hello John shouta five is one to two vest two Go back to shopter one go to shop tatto verse three Go to chapter five",
            utteranceId: "utt-noisy-chain",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => noisyChainCommits.push(d.match.content)
        })
        expect(noisyChainCommits).toEqual(["John 5:1"])

        // Fused accent ASR ("Matthew Shaptawan Vestery" -> Matthew 1:3) & standalone "Chapter four" auto-presenting at highest
        const matDecisions: FastScriptureDecision[] = []
        engine.reset()
        engine.process({
            rawText: "Matthew Shaptawan Vestery",
            utteranceId: "utt-mat-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => matDecisions.push(d)
        })
        expect(matDecisions[0]?.match.content).toBe("Matthew 1:3")
        expect(evaluateAutoPlayPolicy(matDecisions[0].match, { confidence: "highest" })).toBe(true)

        const chapFourDecisions: FastScriptureDecision[] = []
        engine.process({
            rawText: "Chapter four",
            utteranceId: "utt-mat-2",
            isFinal: true,
            currentlyOutputted: "Matthew 1:3",
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => chapFourDecisions.push(d)
        })
        expect(chapFourDecisions[0]?.match.content).toBe("Matthew 4:1")
        expect(chapFourDecisions[0]?.match.confidence).toBe(96)
        expect(evaluateAutoPlayPolicy(chapFourDecisions[0].match, { confidence: "highest" })).toBe(true)
    })

    it("generalizes unseen fused accent tokens, speculative chapter hints, and quoted auto-present threshold", () => {
        const cache = createPhase1TestCache()
        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()

        // Algorithmic decomposition of unseen compound tokens ("chaptatu", "fustri", "Luke shapter 9 us 2")
        expect(correctTheologicalTerms("Matthew chaptatu fustri")).toMatch(/matthew chapter two verse three/i)
        expect(correctTheologicalTerms("Luke shapter 9 us 2")).toMatch(/luke chapter 9 verse 2/i)

        // Single-sentence compound switch: "Matthew chapter 1 verse 3 chapter 4" finishes on Matthew 4:1
        const chainCommits: FastScriptureDecision[] = []
        engine.process({
            rawText: "Matthew chapter 1 verse 3 chapter 4",
            utteranceId: "utt-chain-ch4",
            isFinal: true,
            currentlyOutputted: "Matthew 1:3",
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => chainCommits.push(d)
        })
        expect(chainCommits[0]?.match.content).toBe("Matthew 4:1")
        expect(evaluateAutoPlayPolicy(chainCommits[0].match, { confidence: "highest" })).toBe(true)

        // Speculative interim hint before verse digit arrives
        expect(extractSpeculativeBookChapterHint("Turn with me to Romans chapter 8", cache)).toEqual({ book: "Romans", chapter: 8 })
        expect(extractSpeculativeBookChapterHint("Open Exodus chapter", cache)).toEqual({ book: "Exodus", chapter: 1 })

        // Strong quoted content match (confidence >= 80) auto-presents under highest without waiting in queue
        expect(evaluateAutoPlayPolicy({ type: "scripture", content: "John 3:16", confidence: 82, scriptureMatchType: "content" }, { confidence: "highest" })).toBe(true)
        expect(evaluateAutoPlayPolicy({ type: "scripture", content: "John 3:16", confidence: 76, scriptureMatchType: "content" }, { confidence: "highest" })).toBe(false)

        // Exact noisy user transcript for "exudos chapter 1 vs 2":
        // "Hello What s up always keep water I want you to keep like extradose after one ves to"
        const exDecisions: FastScriptureDecision[] = []
        engine.reset()
        engine.process({
            rawText: "Hello What s up always keep water I want you to keep like extradose after one ves to",
            utteranceId: "utt-extradose",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => exDecisions.push(d)
        })
        expect(exDecisions[0]?.match.content).toBe("Exodus 1:2")
        expect(evaluateAutoPlayPolicy(exDecisions[0].match, { confidence: "highest" })).toBe(true)

        // Ordinary prose "verse to remember" must NOT coerce "to" into "2"
        expect(normalizeMishearingsForReference("This is a good verse to remember")).not.toMatch(/verse\s+(?:two|2)\b/i)
    })

    it("resolves 4-layer accented book & verse slots, collision pairs, canonical bounds, and avoids stopword false positives", async () => {
        await ensureCmuDictLoaded()
        resetBookPriors()

        const base = createPhase1TestCache()
        const referenceIndex = new Map(base.referenceIndex)
        referenceIndex.set("esther 1", { bookName: "Esther", chapterNumber: 1, startVerseId: 800, verseCount: 22 })
        referenceIndex.set("esther 2", { bookName: "Esther", chapterNumber: 2, startVerseId: 822, verseCount: 23 })
        referenceIndex.set("exodus 14", { bookName: "Exodus", chapterNumber: 14, startVerseId: 845, verseCount: 31 })

        const cache: BibleCacheData = {
            ...base,
            bookNames: [...base.bookNames, "Esther"],
            refRegex: /\b(John|Psalms?|Romans|Exodus|Esther|Isaiah|Luke|Numbers|Matthew)\s+(\d+)(?:[:.](\d+)(?:-(\d+))?)?\b/giu,
            referenceIndex,
            verseToIdMap: new Map([
                ["exodus 1:2", 0],
                ["esther 1:2", 1]
            ]),
            vocabPool: ["reuben", "simeon", "levi", "judah", "ahasuerus", "shushan", "throne"],
            vocabToIdMap: new Map([
                ["reuben", 0],
                ["simeon", 1],
                ["levi", 2],
                ["judah", 3],
                ["ahasuerus", 4],
                ["shushan", 5],
                ["throne", 6]
            ]),
            wordIdf: new Float32Array([4.5, 4.5, 4.5, 4.5, 4.8, 4.8, 4.0]),
            verseTokensOffsets: new Uint32Array([0, 4, 7]),
            verseTokens: new Uint32Array([0, 1, 2, 3, 4, 5, 6])
        }

        const detector = new BibleSearchDetector(cache)
        const engine = new FastScriptureEngine()

        // 1. Everyday phrase with stopwords must never be aligned into Ezra/Esther
        expect(detector.findReferenceMatch(correctTheologicalTerms("At the one place we walked together."))).toBeNull()
        expect(detector.findReferenceMatch(correctTheologicalTerms("At the one west."))).toBeNull()

        // 2. Phonetic slot repair recovers "bestow" and "bist du?" strictly after "<Book> chapter one"
        const repaired = repairAccentedBookAndVerseSlots("At the one west. Esther does chapter one bestow. Esther, chapter one, bist du?")
        expect(repaired).not.toMatch(/ezra|esther.*at the/i)
        expect(repaired).toMatch(/Esther chapter one verse 2/i)
        expect(repaired).toMatch(/Esther chapter one verse 2\?/i)

        // 3. Exact user transcript picks Exodus 1:2 via collision resolution & emits Esther 1:2 runner-up chip
        const rawUserUtterance =
            "At the one west. Esther, chapter one, verse two. Esther does chapter one bestow. Exodus chapter one verse two. Esther, chapter one, bist du?"
        const decisions: FastScriptureDecision[] = []
        engine.process({
            rawText: rawUserUtterance,
            utteranceId: "utt-exodus-esther-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: cache,
            settleMs: 0,
            onCommit: (d) => decisions.push(d)
        })
        expect(decisions.length).toBeGreaterThanOrEqual(1)
        const resolved = disambiguateReferenceCollision({
            match: decisions[decisions.length - 1].match,
            rawText: rawUserUtterance,
            cacheData: cache,
            asrConfidence: 68
        })
        expect(resolved.match.content).toBe("Exodus 1:2")
        expect(resolved.alternatives?.some((a) => a.content === "Esther 1:2")).toBe(true)

        // 4. Canonical bounds healing: Esther has only 10 chapters, so "Esther 14:2" self-heals to "Exodus 14:2"
        const healedBounds = resolveCanonicalBoundsCollision("Esther", 14, 2, cache)
        expect(healedBounds?.bookName).toBe("Exodus")
        expect(detector.findReferenceMatch("Turn to Esther 14:2")?.content).toBe("Exodus 14:2")
        expect((await detector.search("Turn to Esther 14 verse 2", ""))?.content).toBe("Exodus 14:2")

        // 5. Live 3-6 spoken-word verse confirmation switches ambiguous "Esther 1:2" -> "Exodus 1:2"
        const textConfirmed = disambiguateReferenceCollision({
            match: { type: "scripture", content: "Esther 1:2", confidence: 90 },
            rawText: "Esther chapter 1 verse 2 Reuben Simeon Levi and Judah",
            cacheData: cache,
            asrConfidence: 74
        })
        expect(textConfirmed.match.content).toBe("Exodus 1:2")
        expect(textConfirmed.reason).toBe("verse_text")

        // 6. BCV must NEVER match English copula "is 9 to 10" -> Isaiah 9:1 or "is 40" -> Isaiah 40:1
        const isaiah46Cache: BibleCacheData = {
            ...cache,
            referenceIndex: new Map([
                ...cache.referenceIndex,
                ["isaiah 9", { bookName: "Isaiah", chapterNumber: 9, startVerseId: 880, verseCount: 21 }],
                ["isaiah 40", { bookName: "Isaiah", chapterNumber: 40, startVerseId: 901, verseCount: 31 }],
                ["isaiah 46", { bookName: "Isaiah", chapterNumber: 46, startVerseId: 932, verseCount: 13 }]
            ])
        }
        const isaDetector = new BibleSearchDetector(isaiah46Cache)
        expect(
            await isaDetector.search(
                "Who met the home who craves tomorrow? Getting as value of what you say is 9 to 10. No one knows tomorrow like God. Open Create a WordPress tool.",
                null
            )
        ).toBeNull()
        expect((await isaDetector.search("Give me Isaiah 46 9 to 10", null))?.content).toBe("Isaiah 46:9-10")

        // 7. Streaming chapter-only partials ("Isaiah 4", "Isaiah 46.") must hold safely without emitting :1 stubs before "verse 9" arrives
        const streamingCommits: FastScriptureDecision[] = []
        engine.reset()
        engine.process({
            rawText: "Isaiah 4",
            utteranceId: "utt-isa-partial",
            isFinal: false,
            currentlyOutputted: null,
            detector: isaDetector,
            cacheData: isaiah46Cache,
            settleMs: 115,
            onCommit: (d) => streamingCommits.push(d)
        })
        engine.process({
            rawText: "Isaiah 46.",
            utteranceId: "utt-isa-partial",
            isFinal: false,
            currentlyOutputted: null,
            detector: isaDetector,
            cacheData: isaiah46Cache,
            settleMs: 115,
            onCommit: (d) => streamingCommits.push(d)
        })
        expect(streamingCommits).toHaveLength(0)

        engine.process({
            rawText: "Isaiah chapter 46 verse 9.",
            utteranceId: "utt-isa-partial",
            isFinal: true,
            currentlyOutputted: null,
            detector: isaDetector,
            cacheData: isaiah46Cache,
            settleMs: 115,
            onCommit: (d) => streamingCommits.push(d)
        })
        expect(streamingCommits).toHaveLength(1)
        expect(streamingCommits[0].match.content).toBe("Isaiah 46:9")
        expect(streamingCommits[0].match.confidence).toBe(98)
        engine.clearPendingSettle()
    })
})

describe("Very Smart Contextual Scripture Navigation & Veto Guards", () => {
    function createSmartNavCache(): BibleCacheData {
        const base = createPhase1TestCache()
        const referenceIndex = new Map([
            ...base.referenceIndex.entries(),
            ["luke 17", { bookName: "Luke", chapterNumber: 17, startVerseId: 900, verseCount: 37 }],
            ["luke 18", { bookName: "Luke", chapterNumber: 18, startVerseId: 937, verseCount: 43 }],
            ["revelation 20", { bookName: "Revelation", chapterNumber: 20, startVerseId: 980, verseCount: 15 }]
        ])

        const vocabPool = ["thank", "healed", "lepers", "cleansed", "rise", "faith"]
        const vocabToIdMap = new Map(vocabPool.map((w, i) => [w, i]))
        const wordIdf = new Float32Array(vocabPool.length).fill(3.2)

        const totalVerses = 995
        const verseOffsets = new Uint32Array(totalVerses + 1)
        const luke1719Id = 900 + 18
        for (let v = luke1719Id + 1; v <= totalVerses; v++) {
            verseOffsets[v] = 4
        }
        const verseTokens = new Uint32Array([1, 2, 4, 5])

        return {
            ...base,
            referenceIndex,
            versePool: [...base.versePool, ...Array.from({ length: totalVerses }, (_, i) => (i === luke1719Id ? "Luke 17:19" : ""))],
            verseToIdMap: new Map([...base.verseToIdMap.entries(), ["luke 17:19", luke1719Id]]),
            vocabPool,
            vocabToIdMap,
            wordIdf,
            verseTokensOffsets: verseOffsets,
            verseTokens,
            bookNames: [...base.bookNames, "Luke", "Revelation"],
            totalVerses
        }
    }

    it("commits bare standalone numbers, relative preacher navigation, chapter/verse shorthand, and positional bounds cleanly", () => {
        vi.useFakeTimers()
        try {
            const cache = createSmartNavCache()
            const detector = new BibleSearchDetector(cache)
            const engine = new FastScriptureEngine()

            let currentRef: string | null = "Luke 17:18"
            const history: string[] = ["Luke 17:18"]
            const commits: FastScriptureDecision[] = []

            const send = (utteranceId: string, rawText: string, isFinal = false) => {
                engine.process({
                    rawText,
                    utteranceId,
                    isFinal,
                    currentlyOutputted: currentRef,
                    detector,
                    cacheData: cache,
                    referenceHistory: history,
                    settleMs: 520,
                    onCommit: (d) => {
                        commits.push(d)
                        currentRef = d.match.content
                        history.push(d.match.content)
                    }
                })
            }

            // 1. Bare standalone number with trailing punctuation ("19.") -> 0ms instant switch from Luke 17:18 -> Luke 17:19
            send("u-19", "19.")
            expect(commits).toHaveLength(1)
            expect(commits[0].match.content).toBe("Luke 17:19")
            expect(commits[0].kind).toBe("goto_verse")

            // 2. Framed jump ("read 15") -> backward jump in same chapter -> Luke 17:15
            send("u-15", "read 15")
            expect(commits).toHaveLength(2)
            expect(commits[1].match.content).toBe("Luke 17:15")

            // 3. Natural non-numeric forward cues ("Continue.", "Next.", "Keep reading", "Read on")
            send("u-cont", "Continue.")
            expect(commits[2].match.content).toBe("Luke 17:16")
            send("u-next", "Next.")
            expect(commits[3].match.content).toBe("Luke 17:17")
            send("u-keep", "Keep reading")
            expect(commits[4].match.content).toBe("Luke 17:18")
            send("u-readon", "Read on")
            expect(commits[5].match.content).toBe("Luke 17:19")

            // 4. Relative backward cues ("Previous", "Back up")
            send("u-prev", "Previous")
            expect(commits[6].match.content).toBe("Luke 17:18")
            send("u-backup", "Back up")
            expect(commits[7].match.content).toBe("Luke 17:17")

            // 5. Book-less chapter:verse shorthand ("18:25" 0ms instant on partial, "18:2" on finalize) -> Luke 18:25 then Luke 18:2
            send("u-chv-fast", "18:25")
            expect(commits[8].match.content).toBe("Luke 18:25")
            send("u-chv", "18:2", true)
            expect(commits[9].match.content).toBe("Luke 18:2")

            // 6. Positional bounds ("last verse", "first verse") -> Luke 18:43 then Luke 18:1
            send("u-last", "last verse")
            expect(commits[10].match.content).toBe("Luke 18:43")
            send("u-first", "first verse")
            expect(commits[11].match.content).toBe("Luke 18:1")

            // 7. Self-correction tail ("Luke 17:18, oh sorry, 19") -> resolves to 19
            send("u-sorry", "Luke 17:18, oh sorry, 19", true)
            expect(commits[commits.length - 1].match.content).toBe("Luke 17:19")

            engine.clearPendingSettle()
        } finally {
            vi.useRealTimers()
        }
    })

    it("blocks clock times, prose numbers, and cross-book verse hijack while permitting word-overlap verified inline verses", () => {
        vi.useFakeTimers()
        try {
            const cache = createSmartNavCache()
            const detector = new BibleSearchDetector(cache)
            const engine = new FastScriptureEngine()

            const commits: FastScriptureDecision[] = []
            const run = (utteranceId: string, rawText: string, currentlyOutputted = "Luke 17:18") => {
                engine.process({
                    rawText,
                    utteranceId,
                    isFinal: true,
                    currentlyOutputted,
                    detector,
                    cacheData: cache,
                    referenceHistory: ["Luke 17:18"],
                    settleMs: 520,
                    onCommit: (d) => commits.push(d)
                })
                vi.advanceTimersByTime(600)
            }

            // Clock-time, prose number, cross-book, & unknown pre-posed noun vetoes
            run("u-clock", "at 10:30 am")
            run("u-age", "I was 19 years old when this started")
            run("u-rev-hijack", "Revelation 20:99") // Revelation 20 has 15 verses; must NOT hijack Luke 17:18 -> 17:20!
            run("u-unknown-book-hijack", "barnabas 17 vs 19") // Unrecognized pre-posed book word must NOT trigger Luke 17:19!
            expect(commits).toHaveLength(0)

            // Word-overlap verified inline bare number while projecting Luke 17:18 -> resolves Luke 17:19
            run("u-overlap", "in 19 where ten lepers were cleansed and healed by faith", "Luke 17:18")
            expect(commits).toHaveLength(1)
            expect(commits[0].match.content).toBe("Luke 17:19")

            engine.clearPendingSettle()
        } finally {
            vi.useRealTimers()
        }
    })

    it("disambiguates accented all-66-book citations without locking onto the prior active book", () => {
        vi.useFakeTimers()
        try {
            const vocab = ["wisdom", "principal", "thing", "therefore", "get", "understanding", "all", "thy", "getting", "fool", "despiseth", "evil"]
            const vocabToIdMap = new Map(vocab.map((w, idx) => [w, idx]))
            const wordIdf = new Float32Array([4.5, 4.8, 3.0, 2.2, 3.1, 3.8, 1.5, 2.0, 4.2, 4.0, 4.1, 3.2])

            const referenceIndex = new Map<string, { bookName: string; chapterNumber: number; startVerseId: number; verseCount: number }>([
                ["colossians 1", { bookName: "Colossians", chapterNumber: 1, startVerseId: 0, verseCount: 29 }],
                ["colossians 2", { bookName: "Colossians", chapterNumber: 2, startVerseId: 2, verseCount: 23 }],
                ["proverbs 1", { bookName: "Proverbs", chapterNumber: 1, startVerseId: 2, verseCount: 33 }],
                ["proverbs 4", { bookName: "Proverbs", chapterNumber: 4, startVerseId: 3, verseCount: 27 }]
            ])

            const versePool = ["Colossians 1:7", "Colossians 1:9", "Proverbs 1:7", "Proverbs 4:7"]
            const verseToIdMap = new Map(versePool.map((v, i) => [v.toLowerCase(), i]))
            // Tokens per verse:
            // v0 Colossians 1:7 -> [6]
            // v1 Colossians 1:9 -> [5] ("understanding")
            // v2 Proverbs 1:7 -> [9, 10] ("fool", "despiseth")
            // v3 Proverbs 4:7 -> [0, 1, 3, 4, 0, 5] ("wisdom principal therefore get wisdom understanding")
            const verseTokens = new Uint32Array([6, 5, 9, 10, 0, 1, 3, 4, 0, 5])
            const verseTokensOffsets = new Uint32Array([0, 1, 2, 4, 10])

            const cache: BibleCacheData = {
                versePool,
                verseTexts: [
                    "As ye also learned of Epaphras.",
                    "For this cause we also desire that ye might be filled with the knowledge of his will in all wisdom and spiritual understanding.",
                    "The fear of the LORD is the beginning of knowledge: but fools despise wisdom and instruction.",
                    "Wisdom is the principal thing; therefore get wisdom: and with all thy getting get understanding."
                ],
                verseToIdMap,
                referenceIndex,
                vocabPool: vocab,
                vocabToIdMap,
                wordIdf,
                wordPostingsOffsets: new Uint32Array(),
                wordPostings: new Uint32Array(),
                verseTokensOffsets,
                verseTokens,
                bookNames: ["Colossians", "Proverbs"],
                refRegex: /\b(Colossians|Proverbs)\s+(\d+)(?:[:.](\d+)(?:-(\d+))?)?\b/giu,
                totalVerses: 4
            }

            const detector = new BibleSearchDetector(cache)
            const engine = new FastScriptureEngine()
            const commits: FastScriptureDecision[] = []

            engine.process({
                rawText: "That's why the Word of God tells us clusions one and se nine Paul was praying.",
                utteranceId: "u-col-1",
                isFinal: true,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 300,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(400)
            expect(commits).toHaveLength(1)
            expect(commits[0].match.content).toBe("Colossians 1:9")

            engine.process({
                rawText: "This is why the wor tells us him proides ver seven een Get wisdom.",
                utteranceId: "u-prov-47",
                isFinal: true,
                currentlyOutputted: "Colossians 1:9",
                detector,
                cacheData: cache,
                referenceHistory: ["Colossians 1:9"],
                settleMs: 300,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(400)
            expect(commits).toHaveLength(2)
            expect(commits[1].match.content).toBe("Proverbs 4:7")

            // Exact Parakeet 'provides forver seven' ("four verse seven") overrides active Colossians 1:9
            engine.process({
                rawText: "This is why the worord tells us him provides forver seven is the wisdom is the principath",
                utteranceId: "u-prov-forver-47",
                isFinal: true,
                currentlyOutputted: "Colossians 1:9",
                detector,
                cacheData: cache,
                referenceHistory: ["Colossians 1:9"],
                settleMs: 300,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(400)
            expect(commits[2].match.content).toBe("Proverbs 4:7")

            // Unrecognized alien pre-verse word must NOT repeat or trigger active Colossians 1:7
            engine.process({
                rawText: "blargon ver seven right now",
                utteranceId: "u-guard",
                isFinal: true,
                currentlyOutputted: "Colossians 1:9",
                detector,
                cacheData: cache,
                settleMs: 300,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(400)
            expect(commits).toHaveLength(3)

            engine.clearPendingSettle()
        } finally {
            vi.useRealTimers()
        }
    })

    it("resolves Psalms 92:1, fast noisy verse-to-verse advance (92:1->92:2), and 'from W ten to West fifteen' (92:10)", () => {
        vi.useFakeTimers()
        try {
            const vocab = [
                "good", "thing", "give", "thanks", "lord", "sing", "praises", "name", "most", "high",
                "shew", "forth", "lovingkindness", "morning", "faithfulness", "every", "night",
                "horn", "exalt", "anointed", "fresh", "oil"
            ]
            const vocabToIdMap = new Map(vocab.map((w, idx) => [w, idx]))
            const wordIdf = new Float32Array([
                2.5, 2.4, 2.6, 3.2, 1.8, 3.4, 3.6, 2.8, 2.1, 2.9,
                3.5, 3.0, 4.8, 4.2, 4.6, 2.3, 4.1,
                4.3, 4.4, 4.5, 4.2, 4.0
            ])
            const versePool: string[] = []
            const verseTexts: string[] = []
            const flatTokens: number[] = []
            const verseTokensOffsets: number[] = [0]

            for (let v = 1; v <= 15; v++) {
                versePool.push(`Psalms 92:${v}`)
                if (v === 1) {
                    verseTexts.push("It is a good thing to give thanks unto the LORD, and to sing praises unto thy name, O most High:")
                    flatTokens.push(0, 1, 2, 3, 4, 5, 6, 7, 8, 9)
                } else if (v === 2) {
                    verseTexts.push("To shew forth thy lovingkindness in the morning, and thy faithfulness every night.")
                    flatTokens.push(10, 11, 12, 13, 14, 15, 16)
                } else if (v === 10) {
                    verseTexts.push("But my horn shalt thou exalt like the horn of an unicorn: I shall be anointed with fresh oil.")
                    flatTokens.push(17, 18, 17, 19, 20, 21)
                } else {
                    verseTexts.push(`Psalm 92 verse ${v}.`)
                    flatTokens.push(4)
                }
                verseTokensOffsets.push(flatTokens.length)
            }

            const cache: BibleCacheData = {
                versePool,
                verseTexts,
                verseToIdMap: new Map(versePool.map((v, i) => [v.toLowerCase(), i])),
                referenceIndex: new Map([["psalms 92", { bookName: "Psalms", chapterNumber: 92, startVerseId: 0, verseCount: 15 }]]),
                vocabPool: vocab,
                vocabToIdMap,
                wordIdf,
                wordPostingsOffsets: new Uint32Array(),
                wordPostings: new Uint32Array(),
                verseTokensOffsets: new Uint32Array(verseTokensOffsets),
                verseTokens: new Uint32Array(flatTokens),
                bookNames: ["Psalms", "Psalm"],
                refRegex: /\b(Psalms?)\s+(\d+)(?:[:.](\d+)(?:-(\d+))?)?\b/giu,
                totalVerses: versePool.length
            }

            const detector = new BibleSearchDetector(cache)
            const engine = new FastScriptureEngine()
            const commits: FastScriptureDecision[] = []

            // 1. "In the book of Ps Chapter ninety two is one" -> Psalms 92:1
            engine.process({
                rawText: "In the book of Ps Chapter ninety two is one and it's a good thing to give thanks to the Lord",
                utteranceId: "u-ps92-1",
                isFinal: true,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(300)
            expect(commits[0]?.match.content).toBe("Psalms 92:1")

            // 2. Noisy sequential verse advance ("love and kindness in the morning and I faitfulness") -> Psalms 92:2
            const follow = matchUpcomingVerseFromCache(
                cache,
                "Psalms 92:1",
                "is that to show for d love and kindness in the morning and I faitfulness"
            )
            expect(follow?.ref).toBe("Psalms 92:2")

            // 3. "And then from W ten to West fifteen" while Psalms 92:2 is active -> Psalms 92:10-15 -> display Psalms 92:10
            engine.process({
                rawText: "And then from W ten to West fifteen We see God responding to things that are not even asked for.",
                utteranceId: "u-ps92-10",
                isFinal: true,
                currentlyOutputted: "Psalms 92:2",
                detector,
                cacheData: cache,
                referenceHistory: ["Psalms 92:1", "Psalms 92:2"],
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(300)
            expect(commits[1]?.match.content).toBe("Psalms 92:10-15")
            expect(splitRangeForInitialDisplay(commits[1].match.content)).toEqual({
                displayRef: "Psalms 92:10",
                rangeEnd: 15
            })

            // 4. "In the book of Pal Chapter ninety two is one and two" -> Psalms 92:1-2 -> displays Psalms 92:1 (never Micah/Malachi)
            engine.process({
                rawText: "In the book of Pal Chapter ninety two is one and two it's a good thing to give thanks to the Lord",
                utteranceId: "u-ps92-pal",
                isFinal: true,
                currentlyOutputted: null,
                detector,
                cacheData: cache,
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(300)
            expect(commits[2]?.match.content).toBe("Psalms 92:1-2")
            expect(splitRangeForInitialDisplay(commits[2].match.content).displayRef).toBe("Psalms 92:1")

            // 5. Noisy 92:2 advance ("lo and kindness in the morning. and th faitfulness every night") -> Psalms 92:2
            const follow2 = matchUpcomingVerseFromCache(
                cache,
                "Psalms 92:1",
                "Is that to shoe for d lo and kindness in the morning. and th faitfulness every night"
            )
            expect(follow2?.ref).toBe("Psalms 92:2")

            // 6. Bare "And then from ten to fifteen we see God responding..." while Psalms 92:2 is active -> Psalms 92:10-15
            engine.process({
                rawText: "And then from ten to fifteen we see God responding to things that are notable",
                utteranceId: "u-ps92-bare-range",
                isFinal: true,
                currentlyOutputted: "Psalms 92:2",
                detector,
                cacheData: cache,
                referenceHistory: ["Psalms 92:1", "Psalms 92:2"],
                settleMs: 220,
                onCommit: (d) => commits.push(d)
            })
            vi.advanceTimersByTime(300)
            expect(commits[3]?.match.content).toBe("Psalms 92:10-15")
            expect(splitRangeForInitialDisplay(commits[3].match.content).displayRef).toBe("Psalms 92:10")

            // 7. Guard: "much faster" must NEVER rewrite to "Micah verse three" even inside a scripture context
            expect(correctTheologicalTerms("God answers thanksgiving prayers much faster than in supplications")).not.toMatch(/Micah/i)
            expect(correctTheologicalTerms("much faster verse 1")).not.toMatch(/Micah/i)

            engine.clearPendingSettle()
        } finally {
            vi.useRealTimers()
        }
    })

    it("executes Custom Voice Commands cleanly once per utterance and holds IncompleteRef 15s for Queue-Only safety", () => {
        vi.useFakeTimers()
        try {
            const cache = createPhase1TestCache()
            const detector = new BibleSearchDetector(cache)
            const engine = new FastScriptureEngine()

            const commits: FastScriptureDecision[] = []
            const queuedRefs: string[] = []
            const customCommands = [
                { id: "c1", phrase: "next slide", action: "next_slide" as const },
                { id: "c2", phrase: "wipe screen", action: "clear_scripture" as const },
                { id: "c3", phrase: "jump forward", action: "next_verse" as const }
            ]

            // 1. Custom command emits once per utterance even across partial + final replays
            engine.process({
                rawText: "Okay next slide",
                utteranceId: "u-cmd-1",
                isFinal: false,
                currentlyOutputted: "John 3:16",
                detector,
                cacheData: cache,
                customCommands,
                onCommit: (d) => commits.push(d)
            })
            engine.process({
                rawText: "Okay next slide",
                utteranceId: "u-cmd-1",
                isFinal: true,
                currentlyOutputted: "John 3:16",
                detector,
                cacheData: cache,
                customCommands,
                onCommit: (d) => commits.push(d)
            })
            expect(commits).toHaveLength(1)
            expect(commits[0].kind).toBe("custom_command")
            expect(commits[0].customAction?.action).toBe("next_slide")

            // 2. Custom next_verse advances cleanly after multi-verse range context ("John 5:1-2" -> "John 5:3")
            engine.process({
                rawText: "jump forward",
                utteranceId: "u-cmd-2",
                isFinal: true,
                currentlyOutputted: "John 5:1-2",
                detector,
                cacheData: cache,
                customCommands,
                onCommit: (d) => commits.push(d)
            })
            expect(commits[1]?.match.content).toBe("John 5:3")

            // 3. Paused "Turn to Acts" holds silently and queues Acts 1:1 after 15s WITHOUT firing live projection onCommit
            const actsCache: BibleCacheData = {
                ...cache,
                referenceIndex: new Map([
                    ...cache.referenceIndex.entries(),
                    ["acts 1", { bookName: "Acts", chapterNumber: 1, startVerseId: 900, verseCount: 26 }]
                ]),
                bookNames: [...cache.bookNames, "Acts"]
            }
            const actsDetector = new BibleSearchDetector(actsCache)
            engine.process({
                rawText: "Turn to Acts",
                utteranceId: "u-inc-1",
                isFinal: true,
                currentlyOutputted: "John 3:16",
                detector: actsDetector,
                cacheData: actsCache,
                onIncompleteQueueOnly: (ref) => queuedRefs.push(ref),
                onCommit: (d) => commits.push(d)
            })
            expect(commits).toHaveLength(2)
            expect(queuedRefs).toHaveLength(0)

            vi.advanceTimersByTime(15_050)
            expect(commits).toHaveLength(2)
            expect(queuedRefs).toEqual(["Acts 1:1"])

            engine.reset()
        } finally {
            vi.useRealTimers()
        }
    })
})

describe("1 Peter 3:15 accented verse slots (never collapse 15 -> 4)", () => {
    it("drops filler 'for' and joins split -teen numbers in reference slots", () => {
        expect(normalizeMishearingsForReference("1 Peter chapter 3 verse for fifteen")).toMatch(/verse\s+fifteen/i)
        expect(normalizeMishearingsForReference("1 Peter 3 for 15")).toMatch(/3\s+verse\s+15/i)
        expect(normalizeMishearingsForReference("1 Peter chapter three verse fif teen")).toMatch(/verse\s+fifteen/i)
        expect(normalizeMishearingsForReference("Psalm 23 verse for")).toMatch(/verse\s+four/i)
    })

    it("projects 1 Peter 3:15 accurately even when 'verse' is omitted right before 'But sanctify' or split across pause", () => {
        const baseCache = createPhase1TestCache()
        const peterCache: BibleCacheData = {
            ...baseCache,
            referenceIndex: new Map([
                ...baseCache.referenceIndex.entries(),
                ["1 peter 3", { bookName: "1 Peter", chapterNumber: 3, startVerseId: 800, verseCount: 22 }],
                ["psalms 103", { bookName: "Psalms", chapterNumber: 103, startVerseId: 830, verseCount: 22 }]
            ]),
            bookNames: [...baseCache.bookNames, "1 Peter"]
        }
        const detector = new BibleSearchDetector(peterCache)
        const engine = new FastScriptureEngine()
        const commits: string[] = []

        // 1. Bare "15" followed immediately by verse quote without "verse" keyword
        engine.process({
            rawText: "1 Peter chapter 3 15 But sanctify the Lord God in your hearts and be ready always",
            utteranceId: "u-pet-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: peterCache,
            onCommit: (d) => commits.push(d.match.content)
        })
        expect(commits[0]).toBe("1 Peter 3:15")

        // 2. Spoken word "fifteen" without "verse" keyword (must NOT be corrupted by phoneticAligner into verse 4!)
        engine.process({
            rawText: "First Peter chapter three, fifteen. But sanctify the Lord God in your heart.",
            utteranceId: "u-pet-2",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: peterCache,
            onCommit: (d) => commits.push(d.match.content)
        })
        expect(commits[1]).toBe("1 Peter 3:15")

        // 3. TinyASR interim pause ellipsis ("1 Peter chapter 3…") held until "15" arrives
        vi.useFakeTimers()
        try {
            const streamCommits: string[] = []
            engine.process({
                rawText: "1 Peter chapter 3…",
                utteranceId: "u-pet-3",
                isFinal: false,
                currentlyOutputted: null,
                detector,
                cacheData: peterCache,
                settleMs: 520,
                onCommit: (d) => streamCommits.push(d.match.content)
            })
            expect(streamCommits).toHaveLength(0)

            vi.advanceTimersByTime(320)
            engine.process({
                rawText: "1 Peter chapter 3, 15, But sanctify the Lord God",
                utteranceId: "u-pet-3",
                isFinal: false,
                currentlyOutputted: null,
                detector,
                cacheData: peterCache,
                settleMs: 520,
                onCommit: (d) => streamCommits.push(d.match.content)
            })
            expect(streamCommits).toEqual(["1 Peter 3:15"])
        } finally {
            vi.useRealTimers()
        }

        // 4. Cross-utterance finalized split ("1 Peter chapter 3." | "fifteen. But sanctify...")
        const splitCommits: string[] = []
        engine.reset()
        engine.process({
            rawText: "1 Peter chapter 3.",
            utteranceId: "u-pet-4a",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: peterCache,
            onCommit: (d) => splitCommits.push(d.match.content)
        })
        engine.process({
            rawText: "fifteen. But sanctify the Lord God in your hearts.",
            utteranceId: "u-pet-4b",
            isFinal: true,
            currentlyOutputted: splitCommits[0] || null,
            detector,
            cacheData: peterCache,
            onCommit: (d) => splitCommits.push(d.match.content)
        })
        expect(splitCommits[splitCommits.length - 1]).toBe("1 Peter 3:15")
    })
})

describe("Psalm 103, verse 1 & Prayer Mode exit", () => {
    it("resolves 'Why are we giving thanks to God as a church? Psalm 103, verse 1.' and auto-presents at highest confidence", () => {
        const baseCache = createPhase1TestCache()
        const kjvCache: BibleCacheData = {
            ...baseCache,
            referenceIndex: new Map([
                ...baseCache.referenceIndex.entries(),
                ["psalm 103", { bookName: "Psalm", chapterNumber: 103, startVerseId: 900, verseCount: 22 }]
            ]),
            bookNames: [...baseCache.bookNames, "Psalm"]
        }
        const detector = new BibleSearchDetector(kjvCache)
        const engine = new FastScriptureEngine()
        const commits: FastScriptureDecision[] = []

        engine.process({
            rawText: "Why are we giving thanks to God as a church? Psalm 103, verse 1.",
            utteranceId: "u-ps103-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: kjvCache,
            onCommit: (d) => commits.push(d)
        })

        expect(commits).toHaveLength(1)
        expect(commits[0].match.content).toBe("Psalm 103:1")
        expect(commits[0].match.confidence).toBeGreaterThanOrEqual(96)
        expect(
            evaluateAutoPlayPolicy(commits[0].match, { confidence: "highest", autoPresentContextual: true }, { isContextual: commits[0].isContextual })
        ).toBe(true)
    })

    it("handles TinyASR 'Psalm 1 O 3 ver 1', Peel 'Psalm one oh three, verse one', Kirinki 'Some one oh three was one', and Psalm 119 without drifting to 1 Peter 3:16", () => {
        const baseCache = createPhase1TestCache()
        const kjvCache: BibleCacheData = {
            ...baseCache,
            referenceIndex: new Map([
                ...baseCache.referenceIndex.entries(),
                ["1 peter 3", { bookName: "1 Peter", chapterNumber: 3, startVerseId: 800, verseCount: 22 }],
                ["psalm 103", { bookName: "Psalm", chapterNumber: 103, startVerseId: 900, verseCount: 22 }],
                ["psalm 119", { bookName: "Psalm", chapterNumber: 119, startVerseId: 1000, verseCount: 176 }]
            ]),
            bookNames: [...baseCache.bookNames, "1 Peter", "Psalm"]
        }
        const detector = new BibleSearchDetector(kjvCache)

        for (const [id, text, expected] of [
            ["u-tiny", "Why are we given thanks to God as a church? Psalm 1 O 3 ver 1.", "Psalm 103:1"],
            ["u-tiny-fused1", "psalm 1 o3 verse 1", "Psalm 103:1"],
            ["u-tiny-fused2", "psalm 1 03 verse 3", "Psalm 103:3"],
            ["u-peel", "Giving thanks to God as a church. Psalm one oh three, verse one. Bless the Lord who my soul.", "Psalm 103:1"],
            ["u-kirinki", "Why Are we giving thanks to God? as a church, Some one oh three was one. Blessed and Lord who my soul", "Psalm 103:1"],
            ["u-ps119", "Turn to Psalm one nineteen verse 11.", "Psalm 119:11"]
        ] as const) {
            const engine = new FastScriptureEngine()
            const commits: string[] = []
            engine.process({
                rawText: text,
                utteranceId: id,
                isFinal: true,
                currentlyOutputted: "1 Peter 3:15",
                detector,
                cacheData: kjvCache,
                onCommit: (d) => commits.push(d.match.content)
            })
            expect(commits, `${id}: ${text}`).toEqual([expected])
        }

        // Exact boundary 95% auto-presents immediately under "highest"
        expect(evaluateAutoPlayPolicy({ type: "scripture", content: "Psalm 103:1", confidence: 95 }, { confidence: "highest" })).toBe(true)
    })

    it("heals 'Isaiah 29:1 and 12' -> 'Isaiah 29:11-12' and blocks uncued regression from Isaiah 29:11 back to 29:1", () => {
        const baseCache = createPhase1TestCache()
        const isaCache: BibleCacheData = {
            ...baseCache,
            referenceIndex: new Map([
                ...baseCache.referenceIndex.entries(),
                ["isaiah 29", { bookName: "Isaiah", chapterNumber: 29, startVerseId: 1200, verseCount: 24 }]
            ]),
            bookNames: [...baseCache.bookNames, "Isaiah"]
        }
        const detector = new BibleSearchDetector(isaCache)
        const engine = new FastScriptureEngine()

        // 1. Pastor says "in Isaiah 29:11 and 12" -> Isaiah 29:11-12 (initial display: Isaiah 29:11)
        const commits1: string[] = []
        engine.process({
            rawText: "In Isaiah 29:11 and 12 the vision of all is become unto you as the words of a book that is sealed",
            utteranceId: "u-isa-1",
            isFinal: true,
            currentlyOutputted: null,
            detector,
            cacheData: isaCache,
            onCommit: (d) => commits1.push(d.match.content)
        })
        expect(commits1).toEqual(["Isaiah 29:11-12"])
        expect(splitRangeForInitialDisplay(commits1[0]).displayRef).toBe("Isaiah 29:11")

        // 2. ASR mishears "Isaiah 29:1 and 12" -> heals cleanly to Isaiah 29:11-12 (NEVER Isaiah 29:1!)
        const commits2: string[] = []
        engine.process({
            rawText: "in Isaiah 29:1 and 12",
            utteranceId: "u-isa-2",
            isFinal: true,
            currentlyOutputted: "Isaiah 29:11",
            detector,
            cacheData: isaCache,
            onCommit: (d) => commits2.push(d.match.content)
        })
        expect(commits2).toEqual(["Isaiah 29:11-12"])
        expect(splitRangeForInitialDisplay(commits2[0]).displayRef).toBe("Isaiah 29:11")

        // 3. While displaying Isaiah 29:11, uncued "Isaiah 29:1" or chapter-only "Isaiah 29" must NOT jump back to 29:1
        const commits3: string[] = []
        for (const [id, text] of [
            ["u-isa-3", "Isaiah 29:1"],
            ["u-isa-4", "as we read in Isaiah 29 about a sealed book"],
            ["u-isa-5", "Isaiah chapter 29"]
        ]) {
            engine.process({
                rawText: text,
                utteranceId: id,
                isFinal: true,
                currentlyOutputted: "Isaiah 29:11",
                detector,
                cacheData: isaCache,
                onCommit: (d) => commits3.push(d.match.content)
            })
        }
        expect(commits3).toEqual([])

        // 4. Explicit reset ("go back to Isaiah 29:1") MUST still be allowed
        const commits4: string[] = []
        engine.process({
            rawText: "Now go back to Isaiah 29:1",
            utteranceId: "u-isa-6",
            isFinal: true,
            currentlyOutputted: "Isaiah 29:11",
            detector,
            cacheData: isaCache,
            onCommit: (d) => commits4.push(d.match.content)
        })
        expect(commits4).toEqual(["Isaiah 29:1"])
    })

    it("handles Genesis 3:4 -> invalid Ephesians 8:9 -> Exodus 8:9 -> chapter 3 -> verse 2 -> go back to verse 3 cleanly without Genesis 3:9 / Exodus 3:9 / Genesis 3:8", () => {
        const baseCache = createPhase1TestCache()
        const seqCache: BibleCacheData = {
            ...baseCache,
            referenceIndex: new Map([
                ...baseCache.referenceIndex.entries(),
                ["genesis 3", { bookName: "Genesis", chapterNumber: 3, startVerseId: 1300, verseCount: 24 }],
                ["exodus 3", { bookName: "Exodus", chapterNumber: 3, startVerseId: 1330, verseCount: 22 }],
                ["exodus 8", { bookName: "Exodus", chapterNumber: 8, startVerseId: 1360, verseCount: 32 }],
                ["ephesians 6", { bookName: "Ephesians", chapterNumber: 6, startVerseId: 1400, verseCount: 24 }]
            ]),
            bookNames: [...baseCache.bookNames, "Genesis", "Exodus", "Ephesians"]
        }
        const detector = new BibleSearchDetector(seqCache)
        const engine = new FastScriptureEngine()

        let current: string | null = null
        const step = (id: string, text: string) => {
            const out: FastScriptureDecision[] = []
            engine.process({
                rawText: text,
                utteranceId: id,
                isFinal: true,
                currentlyOutputted: current,
                detector,
                cacheData: seqCache,
                onCommit: (d) => {
                    out.push(d)
                    current = d.match.content
                }
            })
            return out[0] || null
        }

        expect(step("u1", "Genesis chapter 3, verse 4.")?.match.content).toBe("Genesis 3:4")
        expect(step("u2", "Ephesians 8, verse 9.")).toBeNull()
        // Rolling overlap chunk in BibleSearchDetector must NOT emit Genesis 3:9 from invalid Ephesians 8, verse 9!
        expect(detector.findStandaloneVerseMatch("Genesis chapter 3, verse 4. Ephesians 8, verse 9.", "Genesis 3:4")).toBeNull()

        expect(step("u3", "Exodus chapter eight, verse nine.")?.match.content).toBe("Exodus 8:9")
        const ch3 = step("u4", "Give me chapter 3.")
        expect(ch3?.match.content).toBe("Exodus 3:1")
        // Rolling overlap after chapter 3 must NOT bleed verse 9 from Exodus 8:9 into Exodus 3:9!
        expect(detector.findStandaloneVerseMatch("Exodus chapter 8, verse 9. Give me chapter 3.", "Exodus 3:1")).toBeNull()

        const v2 = step("u5", "Verse two.")
        expect(v2?.match.content).toBe("Exodus 3:2")
        expect(v2?.match.confidence).toBeGreaterThanOrEqual(95)

        const v3 = step("u6", "Go back to verse 3.")
        expect(v3?.match.content).toBe("Exodus 3:3")
        expect(v3?.match.confidence).toBeGreaterThanOrEqual(95)
    })
})

import { get } from "svelte/store"
import { Main } from "../../../types/IPC/Main"
import { sendMain } from "../../IPC/main"
import { addAiActivityLog, ai, aiScene, aiSceneMeta, sttTempDisabled, sttTranscript } from "../../stores"
import { newToast } from "../../utils/common"
import { AiManager } from "../manager/AiManager"
import { correctTheologicalTerms } from "../scripture/phoneticCorrector"
import { applyPersonalDictionary } from "../llm/personalDictionary"
import { filterForeignHallucinations } from "../../../electron/ai/stt/sttHelper"
import { scheduleLiveSummaryNotes } from "../notes/summaryNotes"
import { trimWordsTail } from "../notes/noteFormatter"
import { sharedSceneHost } from "./noiseAndScenePipeline"
import { SttTelemetry } from "./sttTelemetry"

type TranscriptPart = {
    text: string
    interim?: boolean
    lockedPrefix?: string

    startMs?: number
    endMs?: number

    language?: string
    music?: boolean
    crowdReaction?: boolean
    prayer?: boolean
    utteranceEnd?: boolean
    confidence?: number
    glue?: boolean
    lowRms?: boolean
    emittedAt?: number
}

interface PushedWord {
    words: number
    confidence?: number
}

export class Transcript {
    private static readonly MAX_TRANSCRIPT_CHARS = 10000
    private static readonly MAX_NOTE_SOURCE_CHARS = 50000
    private static readonly DEFAULT_VISIBLE_MAX_WORDS = 200
    private static readonly SLOW_CONTENT_IDLE_MS = 600
    private static lastMusicLogAt = 0
    private static lastCrowdLogAt = 0
    private static noteSourceBuffer = ""
    private static noteSourceWordCount = 0
    private static lastFinalizedNorm = ""
    private static lastFinalizedAt = 0

    static getNoteSourceText(): string {
        return (this.noteSourceBuffer || get(sttTranscript).finalized || "").trim()
    }

    static getNoteWordCount(): number {
        if (this.noteSourceBuffer) return this.noteSourceWordCount
        const fin = (get(sttTranscript).finalized || "").trim()
        return fin ? fin.split(/\s+/).length : 0
    }

    static clearNoteSource() {
        this.noteSourceBuffer = ""
        this.noteSourceWordCount = 0
    }

    /** Clears pending partial/chunk buffers on pause, resume, or model switch so old audio words never replay. */
    static resetPendingBuffers() {
        if (this.interimTimeout) {
            clearTimeout(this.interimTimeout)
            this.interimTimeout = null
        }
        this.resetState()
        sttTranscript.update((t) => (t.unprocessed || t.lockedPrefix ? { ...t, unprocessed: "", lockedPrefix: "" } : t))
    }

    /** Completely clears visible Live Transcript, pending buffers, and accumulated note source buffer. */
    static resetAll() {
        this.resetPendingBuffers()
        this.clearNoteSource()
        this.lastFinalizedNorm = ""
        this.lastFinalizedAt = 0
        sttTranscript.set({ finalized: "", unprocessed: "", lockedPrefix: "" })
    }

    static push(part: TranscriptPart) {
        const cfg = get(ai)
        if (!cfg.enabled) return
        // Drop any stray IPC tail packets when paused or explicitly disabled
        if (get(sttTempDisabled) && part.text.trim()) return

        const activeScene = get(aiScene)
        if (part.music || activeScene === "worship") {
            const now = Date.now()
            if (now - this.lastMusicLogAt > 15000) {
                this.lastMusicLogAt = now
                addAiActivityLog("info", "stt", "Worship gate: music/singing suppressed from triggers.")
            }
            return
        }

        // Drop phantom silence/onset hallucinations ("Thank you.", "hmm", "hym") when interim, silent > 500ms, < 1s, or low-RMS
        const silentMs = SttTelemetry.getSilenceDurationMs(Date.now())
        const durationMs =
            typeof part.startMs === "number" && typeof part.endMs === "number" && part.endMs >= part.startMs ? part.endMs - part.startMs : undefined
        const targetLang = cfg.stt?.language || "en"
        const strictEn = cfg.stt?.strictEnglishGuard !== false
        const guardedRaw = filterForeignHallucinations(part.text, part.language || targetLang, strictEn, {
            silentMs,
            isInterim: Boolean(part.interim),
            durationMs,
            lowRms: Boolean(part.lowRms)
        })
        if (!guardedRaw && part.text.trim()) return

        const partialRecvAt = Date.now()
        const rawTextPart = guardedRaw.trim()
        // Ignore transient empty interims between partial and final unless an explicit utterance boundary was signaled
        if (part.interim && !rawTextPart && !part.utteranceEnd) return
        const personalTerms = [...(cfg.stt?.pastorNames || []), ...(cfg.stt?.customChurchTerms || [])]
        const textPart = applyPersonalDictionary(correctTheologicalTerms(rawTextPart), personalTerms)
        const utteranceId = SttTelemetry.nextOrCurrentUtteranceId(!part.interim, partialRecvAt)

        // Unified Acoustic + Lexical Scene Transitions (Crowd Shouts "Amen!" + Prayer Mode)
        const crowdEnabled = cfg.stt?.crowdReactionFilter !== false
        const prayerEnabled = cfg.stt?.prayerModeDetection !== false
        if (!part.interim && textPart) {
            const textScene = sharedSceneHost.evaluateText(textPart, part.confidence, {
                crowdFilterEnabled: crowdEnabled,
                prayerDetectionEnabled: prayerEnabled
            })

            if (crowdEnabled && (part.crowdReaction || activeScene === "crowd_reaction" || textScene?.scene === "crowd_reaction")) {
                const now = Date.now()
                const label = textScene?.subLabel || `Congregation: ${textPart || "Amen / Applause"}`
                aiScene.set("crowd_reaction")
                aiSceneMeta.update((m) => ({
                    ...m,
                    subLabel: label,
                    crowdCount: (m.crowdCount || 0) + 1,
                    changedAt: now
                }))
                if (now - this.lastCrowdLogAt > 4000) {
                    this.lastCrowdLogAt = now
                    addAiActivityLog("info", "stt", `Crowd response ignored in notes: "${textPart || "Applause"}"`)
                }
                setTimeout(() => {
                    if (get(aiScene) === "crowd_reaction" && Date.now() - get(aiSceneMeta).changedAt >= 1450) {
                        aiScene.set("speech")
                        aiSceneMeta.update((m) => ({ ...m, subLabel: "" }))
                    }
                }, 1500)
                return
            }

            if (prayerEnabled && textScene) {
                if (textScene.scene === "prayer" && activeScene !== "prayer") {
                    aiScene.set("prayer")
                    aiSceneMeta.update((m) => ({ ...m, subLabel: textScene.subLabel || "Prayer Mode", changedAt: Date.now() }))
                    addAiActivityLog("info", "stt", `Entered ${textScene.subLabel || "Prayer Mode"} (notes paused; explicit citations honored).`)
                } else if (activeScene === "prayer" && textScene.scene === "speech") {
                    aiScene.set("speech")
                    aiSceneMeta.update((m) => ({ ...m, subLabel: "", changedAt: Date.now() }))
                    addAiActivityLog("info", "stt", "Returned from Prayer Mode to sermon speech.")
                }
            }
        }

        if (!part.interim && textPart) {
            const normFinal = textPart.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
            if (normFinal && normFinal === this.lastFinalizedNorm && partialRecvAt - this.lastFinalizedAt < 2500) {
                return
            }
            this.lastFinalizedNorm = normFinal
            this.lastFinalizedAt = partialRecvAt
        }

        const visibleMaxSetting = cfg.autoFlush?.transcriptMaxWords
        const visibleMaxWords = typeof visibleMaxSetting === "number" ? visibleMaxSetting : this.DEFAULT_VISIBLE_MAX_WORDS

        sttTranscript.update((t) => {
            if (part.interim) return { ...t, unprocessed: textPart, lockedPrefix: part.lockedPrefix ? correctTheologicalTerms(part.lockedPrefix) : "" }

            const wordCount = part.glue ? 0 : textPart.split(/\s+/).filter(Boolean).length
            this.pushed = [...this.pushed, { words: wordCount, confidence: part.confidence }].slice(-15)

            const separator = t.finalized && !part.glue ? " " : ""
            const rawCombined = t.finalized + separator + textPart
            const finalized =
                visibleMaxWords > 0 ? trimWordsTail(rawCombined, visibleMaxWords) : rawCombined.slice(-this.MAX_TRANSCRIPT_CHARS)

            return { finalized, unprocessed: "", lockedPrefix: "" }
        })

        if (!part.interim && textPart) {
            // Persist every finalized line straight to Documents/FreeShow/Notes/YYYY-MM-DD_Live_Transcript.txt
            sendMain(Main.AI_APPEND_TRANSCRIPT, { text: textPart })

            // Only keep noteSourceBuffer in RAM when Auto-Update Summary Notes Live is enabled
            if (cfg.autoNotes !== false && activeScene !== "prayer") {
                const noteSep = this.noteSourceBuffer && !part.glue ? " " : ""
                const nextBuf = this.noteSourceBuffer + noteSep + textPart
                if (nextBuf.length > this.MAX_NOTE_SOURCE_CHARS) {
                    this.noteSourceBuffer = nextBuf.slice(-this.MAX_NOTE_SOURCE_CHARS)
                    this.noteSourceWordCount = this.noteSourceBuffer.trim().split(/\s+/).length
                } else {
                    this.noteSourceBuffer = nextBuf
                    this.noteSourceWordCount += part.glue ? 0 : textPart.split(/\s+/).filter(Boolean).length
                }
                scheduleLiveSummaryNotes(this.noteSourceBuffer, cfg.instructions)
            } else if (this.noteSourceBuffer) {
                this.clearNoteSource()
            }
        }

        // Phase 1A Zero-Debounce Synchronous Fast-Path on EVERY interim/final chunk
        if (rawTextPart) {
            AiManager.processFastPath({
                rawText: rawTextPart,
                utteranceId,
                isFinal: !part.interim,
                confidence: part.confidence,
                emittedAt: part.emittedAt,
                partialRecvAt
            })
        }

        if (this.interimTimeout) clearTimeout(this.interimTimeout)

        // Pause heavy 31k-verse JS TF-IDF / FTS5 content scans on interims so live audio capture stays zero-stutter;
        // FastScriptureEngine (<1ms) already handles explicit citations & commands on every interim/final.
        if (!part.interim && textPart) {
            const now = Date.now()
            if (now - this.lastSlowContentAt >= 1400) {
                this.lastSlowContentAt = now
                this.processPendingChunk(false)
            } else {
                this.interimTimeout = setTimeout(() => {
                    this.interimTimeout = null
                    this.lastSlowContentAt = Date.now()
                    this.processPendingChunk(false)
                }, 1400 - (now - this.lastSlowContentAt))
            }
        }
    }

    static copy() {
        const text = get(sttTranscript).finalized
        if (!text) return

        navigator.clipboard.writeText(text)
        newToast("actions.copied")
    }

    private static processPendingChunk(skipDirect = false) {
        const chunk = this.getTranscriptChunk()
        if (chunk.newWordsCount === 0) return

        AiManager.processSTTChunk({ ...chunk, skipDirect })
    }

    private static readonly OVERLAP_WORDS = 8
    private static readonly MAX_CHUNK_WORDS = 120

    private static interimTimeout: ReturnType<typeof setTimeout> | null = null
    private static lastSlowContentAt = 0
    private static lastSentWords: string[] = []
    private static pushed: PushedWord[] = []

    private static confidenceOfLast(wordCount: number): number | undefined {
        let sum = 0
        let words = 0
        let covered = 0

        for (let i = this.pushed.length - 1; i >= 0 && covered < wordCount; i--) {
            const push = this.pushed[i]
            if (push.confidence !== undefined && push.words) {
                sum += push.confidence * push.words
                words += push.words
            }
            covered += push.words
        }

        return words ? Math.round(sum / words) : undefined
    }

    private static getTranscriptChunk() {
        const { finalized = "", unprocessed = "" } = get(sttTranscript)
        const combined = `${finalized} ${unprocessed}`.trim()
        if (!combined) return this.resetState()

        let words = combined.split(/\s+/).filter(Boolean)
        if (!words.length) return this.resetState()

        if (words.length > this.MAX_CHUNK_WORDS) words = words.slice(-this.MAX_CHUNK_WORDS)

        const startIdx = this.calculateStartIndex(words)
        const newWordsCount = words.length - startIdx
        const chunkStartIdx = Math.max(0, startIdx - this.OVERLAP_WORDS)

        this.lastSentWords = words

        return {
            chunkWithOverlap: words.slice(chunkStartIdx).join(" "),
            newWordsCount,
            confidence: this.confidenceOfLast(newWordsCount)
        }
    }

    private static resetState() {
        this.lastSentWords = []
        this.pushed = []
        return { chunkWithOverlap: "", newWordsCount: 0 }
    }

    private static calculateStartIndex(words: string[]): number {
        if (!this.lastSentWords.length) return 0

        const last = this.lastSentWords.map((w) => w.toLowerCase())
        const curr = words.map((w) => w.toLowerCase())

        // 1. Direct prefix match
        let prefixCount = 0
        while (prefixCount < last.length && prefixCount < curr.length && last[prefixCount] === curr[prefixCount]) {
            prefixCount++
        }
        if (prefixCount > 0 && prefixCount >= last.length - 3) return prefixCount

        // 2. Seam match
        const maxSeam = Math.min(last.length, curr.length, 30)
        for (let seam = maxSeam; seam >= 3; seam--) {
            const tail = last.slice(-seam)
            const head = curr.slice(0, seam)
            if (tail.every((w, idx) => w === head[idx])) return seam
        }

        return 0
    }
}

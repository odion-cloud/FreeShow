import type { MatchResult } from "../../../types/ai/Ai"
import type { ConfidenceLevels, CustomVoiceAction, CustomVoiceCommand } from "../../../types/ai/AiSettings"
import type { BibleCacheData } from "./BibleCacheManager"
import { BibleSearchDetector } from "./BibleSearchDetector"
import { normalizeMishearingsForReference } from "./mishearings"
import { normalizeNumbers } from "./numbers"
import { correctTheologicalTerms } from "./phoneticCorrector"
import { CHAPTER_PATTERN, VERSE_PATTERN } from "./referenceDictionary"
import { normalizeReferences, stripStrayLeadingVerseBeforeBook } from "./references"

export type FastIntentKind =
    | "explicit_ref"
    | "goto_verse"
    | "next_verse"
    | "prev_verse"
    | "goto_chapter"
    | "next_chapter"
    | "prev_chapter"
    | "back_to_previous"
    | "back_to_book"
    | "custom_command"
    | "incomplete_ref"

export interface FastScriptureDecision {
    match: MatchResult
    kind: FastIntentKind
    isContextual: boolean
    bypassCooldown: boolean
    consumedKey?: string
    utteranceId: string
    rawText: string
    refNormalizedText: string
    settledByTimer: boolean
    queueOnly?: boolean
    customAction?: { action: CustomVoiceAction; targetBibleId?: string }
}

export interface FastProcessParams {
    rawText: string
    utteranceId: string
    isFinal: boolean
    currentlyOutputted: string | null
    detector: BibleSearchDetector
    cacheData: BibleCacheData
    referenceHistory?: string[]
    customCommands?: CustomVoiceCommand[]
    onIncompleteQueueOnly?: (ref: string) => void
    settleMs?: number
    onCommit: (decision: FastScriptureDecision) => void
}

const RELATIVE_CMD_LIMIT = 80
const MAX_CONSUMED_KEYS = 200

// Note: NEVER split on ':' (chapter:verse) OR commas directly preceding verse/digits ("Psalm 103, verse 1", "1 Peter chapter 3, 15")!
const CLAUSE_SPLIT_RE =
    /(?<=[.!?;\n])\s*|(?<=,)(?!\s*(?:verse|verses|ver|ves|vs\.?|\d+)\b)\s*|\b(?=(?:go\s+(?:back\s+)?to|jump\s+(?:down\s+|back\s+)?to|turn\s+(?:back\s+)?to|switch\s+to|give\s+me|show\s+(?:me|us)|pull\s+up|bring\s+up|put\s+up|move\s+(?:down\s+|back\s+)?to|drop\s+down\s+to|skip\s+to|read\s+(?:verse|chapter)|look\s+at\s+(?:verse|chapter))\b)/iu
const EXPLICIT_CHAPTER_VERSE_RE = /^(.+?)\s+(\d+):(\d+)(?:-(\d+))?$/u
const TRAILING_NUMBER_AT_END_RE = /(\d+)\s*$/u
const FOLLOWING_NOUN_VETO_RE =
    /^\s*(?:things?|points?|years?|days?|weeks?|months?|hours?|minutes?|seconds?|times?|ways?|steps?|reasons?|people|persons?|men|women|percent|dollars?|cents?|naira|pounds?|euros?|am|pm|a\.m\.|p\.m\.|o'clock|old|grade|pages?|chapters?|verses?|hundred|thousand|million)\b/iu
const PROSE_VERSE_PREFIX_veto_RE = /\b(?:in|from|on|by|about|at|reads?|says?|quoting|explained?)\s+$/iu
const CONVERSATIONAL_FOCUS_CUE_RE =
    /\b(?:give\s+(?:me|us)|show\s+(?:me|us)|pull\s+up|bring\s+up|put\s+up|display|project|go\s+(?:down\s+|back\s+|up\s+)?to|jump\s+(?:down\s+|back\s+|up\s+)?to|turn\s+to|move\s+(?:on\s+|down\s+|back\s+|up\s+)?to|drop\s+(?:down\s+)?to|skip\s+to|check|read|see|look\s+at|what\s+does|let'?s\s+(?:read|see|look|go|move|check|jump|continue)|read\s+on|keep\s+reading|down\s+to|up\s+to|back\s+to)\b/iu
const PROSE_ANALYTICAL_VERSE_VETO_RE = /\b(?:as\s+we\s+(?:saw|read)|earlier\s+in|Paul\s+(?:wrote|said|explains?)\s+in|Jesus\s+said\s+in|that\s+was\s+in|compared\s+(?:to|with)|speaking\s+of)\b/iu
const SELF_CORRECTION_RE = /\b(?:oh\s+sorry|sorry|i\s+mean|i\s+meant|wait\s+no|no\s+wait)\b[,:\s]+(.+)$/iu
const EXPLICIT_RESET_TO_V1_RE =
    /\b(?:back\s+to|go\s+back|from\s+(?:the\s+)?(?:beginning|top|start|verse\s+1)|start(?:ing)?\s+(?:at|from)\s+(?:verse\s+1|the\s+beginning)|first\s+verse|top\s+of\s+(?:the\s+)?chapter|beginning\s+of\s+(?:the\s+)?chapter|read\s+from\s+(?:verse\s+)?1)\b/iu
const CLOCK_TIME_VETO_RE = /\b(?:at\s+\d{1,2}:\d{2}|\d{1,2}:\d{2}\s*(?:am|pm|a\.m\.|p\.m\.|o'clock|hours?|hrs?))\b/iu
const AMBIGUOUS_BOOK_TOKENS = new Set(["mark", "job", "acts", "ruth", "judge", "judges", "numbers", "proverbs", "song", "songs", "kings"])

function extractSelfCorrectionTail(rawText: string, bookNames: string[]): string {
    const m = rawText.match(SELF_CORRECTION_RE)
    if (!m?.[1]) return rawText
    const tail = m[1].trim()
    const hasDigitOrNav = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|chapter|verse|next|previous|continue)\b/i.test(tail)
    if (!hasDigitOrNav) return rawText
    const hasBook = bookNames.some((b) => new RegExp(`\\b${b.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "iu").test(tail))
    const hasBooklessChap = /\b\d{1,3}\s*:\s*\d{1,3}\b|\b(?:chapter|chap|ch\.?)\s+\d+/i.test(tail)
    if (hasBook || hasBooklessChap) return tail
    // Tail is a verse/nav refinement (e.g. "Luke 17:18, oh sorry, 19"): preserve prior clause's book/chapter context while stripping correction words
    return rawText.replace(SELF_CORRECTION_RE, `, ${tail}`)
}

function mentionsDifferentBook(clause: string, activeBook: string, cacheData: BibleCacheData): boolean {
    if (!clause || !cacheData?.bookNames?.length) return false
    const activeLower = activeBook.trim().toLowerCase()
    for (const name of cacheData.bookNames) {
        const lower = name.trim().toLowerCase()
        if (!lower || lower === activeLower) continue
        const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
        const re = AMBIGUOUS_BOOK_TOKENS.has(lower)
            ? new RegExp(`\\b${escaped}\\s+(?:(?:chapter|chap|ch\\.?)\\s+)?\\d+\\b`, "iu")
            : new RegExp(`\\b${escaped}(?:\\s+(?:(?:chapter|chap|ch\\.?)\\s+)?\\d+)?\\b`, "iu")
        if (re.test(clause)) return true
    }
    return false
}

/**
 * Predictive pre-staging helper: detects a spoken book (+ optional chapter) on interim partials
 * BEFORE the verse digit completes so chapter caches are warm in <1ms.
 */
export function extractSpeculativeBookChapterHint(rawText: string, cacheData: BibleCacheData): { book: string; chapter: number } | null {
    if (!rawText || !cacheData?.bookNames?.length) return null
    const clean = normalizeMishearingsForReference(correctTheologicalTerms(rawText))
    const tail = clean.length > 90 ? clean.slice(-90) : clean
    const booksRe = cacheData.bookNames.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")
    const m = tail.match(new RegExp(`\\b(${booksRe})\\s+(?:${CHAPTER_PATTERN})\\s*(\\d+)?\\s*$`, "iu"))
    if (!m) return null
    const lowerBook = m[1].trim().toLowerCase()
    const canonical = cacheData.bookNames.find((b) => b.toLowerCase() === lowerBook) || m[1].trim()
    return { book: canonical, chapter: m[2] ? parseInt(m[2], 10) : 1 }
}

const SAFE_PRE_VERSE_WORDS = new Set([
    "chapter", "chap", "ch", "verse", "verses", "ver", "in", "from", "on", "at", "to", "of",
    "and", "or", "but", "the", "that", "this", "with", "for", "by", "about", "go", "going",
    "back", "down", "up", "jump", "move", "turn", "open", "read", "reading", "give", "show",
    "pull", "bring", "put", "display", "project", "continue", "next", "previous", "last",
    "first", "second", "third", "me", "us", "you", "please", "now", "then", "so", "let",
    "its", "it", "does", "do", "did", "what", "where", "which", "who", "is", "was", "were",
    "are", "can", "will", "would", "should", "could"
])

function isAmbiguousGrowingNumber(num: number, maxAllowed: number): boolean {
    if (!Number.isFinite(num) || num <= 0 || maxAllowed <= 0) return false
    // Digit prefix growth ("Psalm 1" -> "11" -> "119", "John 3:1" -> "3:16")
    if (num * 10 <= maxAllowed) return true
    // Spoken "-teen" prefix growth ("six" -> "sixteen", "four" -> "fourteen")
    if (num >= 4 && num <= 9 && 10 + num <= maxAllowed) return true
    // Spoken decade stems ("20" -> "23", "30" -> "35")
    if (num % 10 === 0 && num >= 20 && num + 9 <= maxAllowed) return true
    return false
}

function parseBookChapterVerse(ref: string): { book: string; chapter: number; verse: number; endVerse?: number } | null {
    const m = ref.trim().match(EXPLICIT_CHAPTER_VERSE_RE)
    if (!m) return null
    const chapter = Number(m[2])
    const verse = Number(m[3])
    const endVerse = m[4] ? Number(m[4]) : undefined
    if (!Number.isFinite(chapter) || !Number.isFinite(verse)) return null
    return { book: m[1].trim(), chapter, verse, ...(endVerse && Number.isFinite(endVerse) ? { endVerse } : {}) }
}

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function matchStandaloneBookCue(clause: string, cacheData: BibleCacheData): string | null {
    if (!clause || !cacheData?.bookNames?.length) return null
    if (!/\b(?:turn\s+(?:with\s+me\s+)?to|open(?:\s+your\s+bibles?)?(?:\s+to)?|go\s+to|look\s+at|read\s+(?:from|in)|book\s+of)\b/iu.test(clause)) return null
    if (/\d/.test(clause)) return null

    const clean = clause.replace(/[.,;!?]+$/g, "").trim()
    for (const book of [...cacheData.bookNames].sort((a, b) => b.length - a.length)) {
        const re = new RegExp(`\\b${escapeRegex(book).replace(/\s+/g, "\\s+")}$`, "iu")
        if (re.test(clean)) return book
    }
    return null
}

/**
 * Pure TypeScript Phase 1A Tier-1 Engine:
 * - Zero async yields, zero TF-IDF scans on partials
 * - Two-Stream text preparation (rawText preserved; refNormalizedText strictly for parser)
 * - Stable utteranceId + ${utteranceId}::${cmdType}::${occurrenceIndex} consumed-key dedup
 * - Multi-command clause coalescing & 220ms chapter/verse/decade stability settle (commits even on 1 partial)
 */
export class FastScriptureEngine {
    private consumedKeys = new Map<string, number>()
    private settleTimer: ReturnType<typeof setTimeout> | null = null
    private pendingDecision: FastScriptureDecision | null = null
    private pendingCommitCb: ((decision: FastScriptureDecision) => void) | null = null
    private recentFinalTail = ""
    private recentFinalAt = 0
    private incompleteRef: { bookName: string; chapter?: number; createdAt: number } | null = null
    private incompleteTimer: ReturnType<typeof setTimeout> | null = null

    public clearIncompleteRef() {
        if (this.incompleteTimer) {
            clearTimeout(this.incompleteTimer)
            this.incompleteTimer = null
        }
        this.incompleteRef = null
    }

    public clearPendingSettle() {
        if (this.settleTimer) {
            clearTimeout(this.settleTimer)
            this.settleTimer = null
        }
        this.pendingDecision = null
        this.pendingCommitCb = null
    }

    public reset() {
        this.clearPendingSettle()
        this.clearIncompleteRef()
        this.consumedKeys.clear()
        this.recentFinalTail = ""
        this.recentFinalAt = 0
    }

    private isConsumed(key?: string): boolean {
        return Boolean(key && this.consumedKeys.has(key))
    }

    private markConsumed(key?: string) {
        if (!key) return
        this.consumedKeys.set(key, Date.now())
        if (this.consumedKeys.size > MAX_CONSUMED_KEYS) {
            const oldestKey = this.consumedKeys.keys().next().value
            if (oldestKey) this.consumedKeys.delete(oldestKey)
        }
    }

    /**
     * Produces Two-Stream normalized reference text without touching caller's prose stream.
     */
    public static buildRefNormalizedText(rawText: string, cacheData: BibleCacheData): string {
        const theological = correctTheologicalTerms(rawText)
        const refMishearings = normalizeMishearingsForReference(theological)
        const numbersFixed = normalizeNumbers(refMishearings)
        const preStripped = stripStrayLeadingVerseBeforeBook(numbersFixed, cacheData.bookNames)
        return normalizeReferences(preStripped, cacheData)
    }

    public process(params: FastProcessParams): FastScriptureDecision | null {
        const { rawText, utteranceId, isFinal, currentlyOutputted, detector, cacheData, referenceHistory = [], customCommands = [], onIncompleteQueueOnly, settleMs = 220, onCommit } = params
        const correctedRaw = extractSelfCorrectionTail((rawText || "").trim(), cacheData.bookNames || [])
        const trimmedRaw = correctedRaw.trim()
        if (!trimmedRaw) {
            if (isFinal) this.flushPendingIfAny()
            return null
        }

        const nowMs = Date.now()
        // Expire stale incomplete book ref after 15s
        if (this.incompleteRef && nowMs - this.incompleteRef.createdAt > 15_000) {
            this.clearIncompleteRef()
        }

        // Stitch cross-segment split fragments ("John chapter 3." | "3 verse 16.", or "Now turn to Exodus" | "Chapter 4 verse 5.")
        // ONLY when the previous finalized tail ended with a Bible book or chapter-only stem (never after Book chap:verse)
        const tailFresh = Boolean(this.recentFinalTail) && nowMs - this.recentFinalAt < 6000 && !/:\d+[.,;\s]*$/.test(this.recentFinalTail)
        const endsWithBook =
            tailFresh &&
            cacheData.bookNames.some((b) => new RegExp(`\\b${b.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&").replace(/\\s+/g, "\\\\s+")}[.,;\\s]*$`, "iu").test(this.recentFinalTail))
        const tailEndedAtBookOrChapter =
            tailFresh &&
            (endsWithBook ||
                /(?:\b(?:[1-3]\s+)?[\p{L}]+\s+(?:chapter|chap|ch\.?)(?:\s*\d+)?|\b(?:[1-3]\s+)?[\p{L}]+\s+\d+)[.,;\s]*$/iu.test(this.recentFinalTail))
        const splitNumWord = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)"
        const looksLikeSplitTail = new RegExp(
            `^(?:(?:chapter|chap|ch\\.?)\\s+${splitNumWord}|(?:to\\s+)?${splitNumWord}\\s+(?:verse|ver|v\\.?)|(?:verse|verses|ver|v\\.?)?\\s*${splitNumWord}(?:\\s+and\\s+${splitNumWord})?)\\b`,
            "iu"
        ).test(trimmedRaw)

        let stitchedInput = tailEndedAtBookOrChapter && looksLikeSplitTail ? `${this.recentFinalTail} ${trimmedRaw}` : trimmedRaw
        // Also stitch incomplete book context ("Turn to Acts" -> paused 4s -> "chapter 3 verse 22" / "3 22")
        if (stitchedInput === trimmedRaw && this.incompleteRef && /^(?:(?:chapter|chap|ch\.?)\s*)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)/iu.test(trimmedRaw)) {
            const prefix = this.incompleteRef.chapter ? `${this.incompleteRef.bookName} ${this.incompleteRef.chapter}` : this.incompleteRef.bookName
            stitchedInput = `${prefix} ${trimmedRaw}`
        }

        const refNormalizedText = FastScriptureEngine.buildRefNormalizedText(stitchedInput, cacheData)
        if (isFinal) {
            this.recentFinalTail = trimmedRaw.split(/\s+/).slice(-10).join(" ")
            this.recentFinalAt = nowMs
        }
        // Prevent punctuation-enabled ASR ("Luke 9, 1 and 2" or "Luke chapter 9, verse 1 and 2") from splitting mid-reference
        const bookPrefixRe = cacheData.bookNames.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")
        const bridgedPunctuation = bookPrefixRe
            ? refNormalizedText.replace(
                  new RegExp(`(\\b(?:(?:[1-3]\\s+)?(?:${bookPrefixRe}))\\s*(?:${CHAPTER_PATTERN})?\\s*\\d+)\\s*[,.;]+\\s*(?=(?:${VERSE_PATTERN}|\\d+\\b))`, "giu"),
                  "$1 "
              )
            : refNormalizedText
        const clauses = this.extractClauses(bridgedPunctuation)
        const parsedCurrent = currentlyOutputted ? parseBookChapterVerse(currentlyOutputted) : null

        // Walk clauses left-to-right; keep the LATEST authoritative valid directive AND propagate running context
        // so "Hello John chapter 5 verse 1 to 2 Give me vest 3" resolves John 5:1-2 -> John 5:3 seamlessly.
        let winningDecision: FastScriptureDecision | null = null
        let winningClauseTail = refNormalizedText
        const cmdOccurrenceCounts = new Map<string, number>()
        let runningOutputted = currentlyOutputted
        let runningParsedCurrent = parsedCurrent

        for (let i = 0; i < clauses.length; i++) {
            const clause = clauses[i]
            const nextClause = clauses[i + 1] || ""
            const candidate = this.evaluateClause({
                clause,
                followingText: nextClause,
                rawText: trimmedRaw,
                refNormalizedText,
                utteranceId,
                currentlyOutputted: runningOutputted,
                parsedCurrent: runningParsedCurrent,
                detector,
                cacheData,
                referenceHistory,
                customCommands,
                cmdOccurrenceCounts
            })
            if (candidate) {
                winningDecision = candidate
                winningClauseTail = clause
                if (candidate.match.content) {
                    runningOutputted = candidate.match.content
                    runningParsedCurrent = parseBookChapterVerse(candidate.match.content) || runningParsedCurrent
                }
            }
        }

        if (!winningDecision) {
            // Check for paused IncompleteRef ("Turn to Acts" without chapter/verse): hold silently and surface Acts 1:1 in Queue after 15s
            if (isFinal) {
                const bookCue = matchStandaloneBookCue(clauses[clauses.length - 1] || refNormalizedText, cacheData)
                if (bookCue) {
                    this.clearIncompleteRef()
                    this.incompleteRef = { bookName: bookCue, createdAt: nowMs }
                    this.incompleteTimer = setTimeout(() => {
                        const active = this.incompleteRef
                        this.incompleteRef = null
                        this.incompleteTimer = null
                        if (active) {
                            const chapter1 = cacheData.referenceIndex.get(`${active.bookName.toLowerCase()} 1`)
                            if (chapter1 && chapter1.verseCount >= 1) {
                                onIncompleteQueueOnly?.(`${chapter1.bookName} 1:1`)
                            }
                        }
                    }, 15_000)
                } else if (this.pendingDecision) {
                    return this.flushPendingIfAny()
                }
            }
            return null
        }

        if (winningDecision.kind === "explicit_ref" || winningDecision.kind === "goto_chapter") {
            this.clearIncompleteRef()
        }

        if (this.isConsumed(winningDecision.consumedKey)) {
            if (isFinal && this.pendingDecision && this.pendingDecision.consumedKey !== winningDecision.consumedKey) {
                return this.flushPendingIfAny()
            }
            return null
        }

        const holdReason =
            !isFinal && settleMs > 0
                ? this.getStabilityHold(winningClauseTail, refNormalizedText, winningDecision, cacheData, parsedCurrent, settleMs)
                : 0

        if (holdReason <= 0) {
            this.clearPendingSettle()
            this.markConsumed(winningDecision.consumedKey)
            onCommit(winningDecision)
            return winningDecision
        }

        // Hold for computed stability window. Reset timer cleanly as digits or chapter->verse evolve.
        // When the settle timer expires, ALWAYS commit even if only 1 partial ever arrived!
        if (this.settleTimer) clearTimeout(this.settleTimer)
        this.pendingDecision = { ...winningDecision, settledByTimer: true }
        this.pendingCommitCb = onCommit
        this.settleTimer = setTimeout(() => {
            this.flushPendingIfAny()
        }, holdReason)

        return null
    }

    public flushPendingIfAny(): FastScriptureDecision | null {
        if (this.settleTimer) {
            clearTimeout(this.settleTimer)
            this.settleTimer = null
        }
        const pending = this.pendingDecision
        const cb = this.pendingCommitCb
        this.pendingDecision = null
        this.pendingCommitCb = null
        if (!pending || this.isConsumed(pending.consumedKey)) return null
        this.markConsumed(pending.consumedKey)
        cb?.(pending)
        return pending
    }

    private extractClauses(refText: string): string[] {
        const tail = refText.length > 260 ? refText.slice(-260) : refText
        const parts = tail
            .split(CLAUSE_SPLIT_RE)
            .map((p) => p.trim())
            .filter(Boolean)
        return parts.length ? parts : [tail.trim()]
    }

    private nextKey(utteranceId: string, kind: FastIntentKind, counts: Map<string, number>): string {
        const idx = counts.get(kind) || 0
        counts.set(kind, idx + 1)
        return `${utteranceId}::${kind}::${idx}`
    }

    private evaluateClause(ctx: {
        clause: string
        followingText: string
        rawText: string
        refNormalizedText: string
        utteranceId: string
        currentlyOutputted: string | null
        parsedCurrent: { book: string; chapter: number; verse: number; endVerse?: number } | null
        detector: BibleSearchDetector
        cacheData: BibleCacheData
        referenceHistory: string[]
        customCommands: CustomVoiceCommand[]
        cmdOccurrenceCounts: Map<string, number>
    }): FastScriptureDecision | null {
        const { clause, followingText, rawText, refNormalizedText, utteranceId, currentlyOutputted, parsedCurrent, detector, cacheData, referenceHistory, customCommands, cmdOccurrenceCounts } = ctx

        // 0. User-configured Custom Voice Commands (PewBeam-style phrase -> FreeShow action)
        if (customCommands?.length) {
            const cleanClauseForCustom = clause.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()
            const clauseWordLen = cleanClauseForCustom ? cleanClauseForCustom.split(" ").length : 0
            for (const cmd of customCommands) {
                const phraseClean = (cmd.phrase || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()
                if (phraseClean.length < 2) continue
                const phraseWords = phraseClean.split(" ").length
                if (clauseWordLen > phraseWords + 5) continue
                if (!new RegExp(`\\b${escapeRegex(phraseClean)}\\b`, "i").test(cleanClauseForCustom)) continue

                const cKey = `${utteranceId}::custom::${cmd.id}`
                if (cmd.action === "next_slide" || cmd.action === "prev_slide" || cmd.action === "clear_scripture" || cmd.action === "switch_translation") {
                    return {
                        match: { type: "empty", content: cmd.phrase, confidence: 98 },
                        kind: "custom_command",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: cKey,
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false,
                        customAction: { action: cmd.action, targetBibleId: cmd.targetBibleId }
                    }
                }

                if (cmd.action === "next_verse" && parsedCurrent) {
                    const ch = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
                    const nextV = (parsedCurrent.endVerse ?? parsedCurrent.verse) + 1
                    if (ch && nextV <= ch.verseCount) {
                        return {
                            match: { type: "scripture", content: `${ch.bookName} ${ch.chapterNumber}:${nextV}`, confidence: 98 },
                            kind: "next_verse",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: cKey,
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                } else if (cmd.action === "prev_verse" && parsedCurrent && parsedCurrent.verse > 1) {
                    const ch = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
                    if (ch) {
                        return {
                            match: { type: "scripture", content: `${ch.bookName} ${ch.chapterNumber}:${parsedCurrent.verse - 1}`, confidence: 98 },
                            kind: "prev_verse",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: cKey,
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                } else if (cmd.action === "next_chapter" && parsedCurrent) {
                    const ch = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter + 1}`)
                    if (ch && ch.verseCount >= 1) {
                        return {
                            match: { type: "scripture", content: `${ch.bookName} ${ch.chapterNumber}:1`, confidence: 98 },
                            kind: "next_chapter",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: cKey,
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                } else if (cmd.action === "prev_chapter" && parsedCurrent && parsedCurrent.chapter > 1) {
                    const ch = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter - 1}`)
                    if (ch && ch.verseCount >= 1) {
                        return {
                            match: { type: "scripture", content: `${ch.bookName} ${ch.chapterNumber}:1`, confidence: 98 },
                            kind: "prev_chapter",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: cKey,
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                } else if (cmd.action === "back_to_previous" && referenceHistory.length >= 2) {
                    const prior = referenceHistory.slice().reverse().find((r) => r !== currentlyOutputted)
                    if (prior) {
                        return {
                            match: { type: "scripture", content: prior, confidence: 98 },
                            kind: "back_to_previous",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: cKey,
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                }
            }
        }

        // 1. Explicit full or chapter reference in this clause (e.g., "Romans 5:2", "Psalm 119:1")
        // NOTE: Do NOT attach positional consumedKey to explicit_ref so a 2nd explicit reference inside
        // the same continuous speech segment is never masked by an earlier positional occurrence index.
        const directRef = detector.findReferenceMatch(clause, rawText)
        if (directRef) {
            const parsedDirect = parseBookChapterVerse(directRef.content)
            if (parsedDirect && cacheData.refRegex) {
                const refMatches = Array.from(clause.matchAll(new RegExp(cacheData.refRegex.source, "giu")))
                const lastRefMatch = refMatches[refMatches.length - 1]
                const refEnd = lastRefMatch ? (lastRefMatch.index ?? 0) + lastRefMatch[0].length : -1
                const trailingAfterRef = refEnd >= 0 ? clause.slice(refEnd).trim() : ""
                if (trailingAfterRef.length >= 4) {
                    const trailingDecision = this.evaluateClause({
                        clause: trailingAfterRef,
                        followingText,
                        rawText,
                        refNormalizedText,
                        utteranceId,
                        currentlyOutputted: directRef.content,
                        parsedCurrent: parsedDirect,
                        detector,
                        cacheData,
                        referenceHistory,
                        customCommands,
                        cmdOccurrenceCounts
                    })
                    if (trailingDecision) return trailingDecision
                }
            }

            // Same-chapter backward-to-:1 anti-regression guard:
            // When already displaying Book C:V (V >= 2), block uncued chapter-only ("Isaiah 29" -> :1)
            // AND block uncued teen-to-1 truncation (e.g. Isaiah 29:11 -> "Isaiah 29:1" while reading).
            if (parsedCurrent && parsedDirect && parsedDirect.book.toLowerCase() === parsedCurrent.book.toLowerCase() && parsedDirect.chapter === parsedCurrent.chapter && parsedDirect.verse === 1) {
                const hasResetCue = EXPLICIT_RESET_TO_V1_RE.test(clause) || EXPLICIT_RESET_TO_V1_RE.test(refNormalizedText)
                const isChapterOnlyMention = !/:/.test(clause) && !new RegExp(`\\b(?:${VERSE_PATTERN})\\b`, "iu").test(clause)
                const isTeenTruncation = parsedCurrent.verse >= 10 && parsedCurrent.verse <= 19
                if (!hasResetCue && ((isChapterOnlyMention && parsedCurrent.verse >= 2) || isTeenTruncation)) {
                    return null
                }
            }

            const hasExplicitJumpCue = /\b(?:go\s+(?:back\s+)?to|jump\s+to|turn\s+(?:back\s+)?to|open(?:\s+to)?|back\s+to)\b/iu.test(clause)
            const kind: FastIntentKind = directRef.confidence >= 85 ? "explicit_ref" : "goto_chapter"
            const isContextual = kind === "goto_chapter" && !/:/.test(directRef.content)
            return {
                match: directRef,
                kind,
                isContextual,
                bypassCooldown: hasExplicitJumpCue,
                consumedKey: isContextual ? this.nextKey(utteranceId, kind, cmdOccurrenceCounts) : undefined,
                utteranceId,
                rawText,
                refNormalizedText,
                settledByTimer: false
            }
        }

        // 2. Conversational relative commands anywhere in clause (not restricted to rigid ^ start patterns)
        const cleanClause = clause.replace(/^(?:and|now|then|so|please|let'?s|let\s+us|let\s+me|go\s+ahead\s+and)\s+/iu, "").trim()
        const strippedClause = cleanClause.replace(/^[.,;!?"'()[\]\s]+|[.,;!?"'()[\]\s]+$/gu, "").trim()
        const strippedWords = strippedClause ? strippedClause.split(/\s+/).filter(Boolean).length : 0

        // 1b. Joint phonetic book + missing chapter + quote disambiguation ("Proverbs ver 7 Get wisdom" -> Proverbs 4:7)
        const jointMissingChap = detector.findBookMissingChapterVerseMatch(clause, rawText)
        if (jointMissingChap) {
            return {
                match: jointMissingChap,
                kind: "explicit_ref",
                isContextual: false,
                rawText,
                refNormalizedText,
                settledByTimer: false
            }
        }

        // Cross-book hijack guard: if this clause OR full refNormalizedText explicitly names another Bible book,
        // never fall back to book-less contextual navigation against parsedCurrent.book (prevents 1 Peter 3:16 drift!).
        if (parsedCurrent && (mentionsDifferentBook(strippedClause, parsedCurrent.book, cacheData) || mentionsDifferentBook(refNormalizedText, parsedCurrent.book, cacheData))) {
            return null
        }

        // 2a. Explicit verse intent anywhere in clause ("give me verse 3", "from verse 10 to verse 15", "verse 3")
        const verseRegex = new RegExp(`\\b(?:${VERSE_PATTERN})\\s*(\\d+)(?:\\s*(?:[-–—]|to|through)\\s*(?:(?:${VERSE_PATTERN})\\s*)?(\\d+))?\\b`, "giu")
        const verseMatches = Array.from(strippedClause.matchAll(verseRegex))
        if (verseMatches.length > 0 && parsedCurrent) {
            for (let vi = verseMatches.length - 1; vi >= 0; vi--) {
                const verseMatch = verseMatches[vi]
                const matchIndex = verseMatch.index ?? 0
                const prefix = strippedClause.slice(0, matchIndex)
                const after = strippedClause.slice(matchIndex + verseMatch[0].length)
                if (FOLLOWING_NOUN_VETO_RE.test(after)) continue

                const prevToken = prefix.trim().match(/([A-Za-z]{3,18})$/i)?.[1]?.toLowerCase()
                if (prevToken && !SAFE_PRE_VERSE_WORDS.has(prevToken)) continue

                const hasRangeEnd = Boolean(verseMatch[2])
                const hasFromToRangeCue = hasRangeEnd && /(?:^|\b)from\s*$/iu.test(prefix)
                const hasCue = CONVERSATIONAL_FOCUS_CUE_RE.test(strippedClause) || hasFromToRangeCue
                const isStandaloneShort = strippedClause.replace(/^(?:hello|hi|hey|okay|ok|alright|so|now|and|well|please)\s+/iu, "").trim().length <= verseMatch[0].length + 14
                if (!hasCue) {
                    if (PROSE_VERSE_PREFIX_veto_RE.test(prefix) || PROSE_ANALYTICAL_VERSE_VETO_RE.test(strippedClause)) continue
                    if (!isStandaloneShort) continue
                }

                const startVerse = Number(verseMatch[1])
                const endVerse = verseMatch[2] ? Number(verseMatch[2]) : undefined
                if (startVerse === 1 && parsedCurrent.verse >= 10 && parsedCurrent.verse <= 19 && !EXPLICIT_RESET_TO_V1_RE.test(strippedClause)) {
                    continue
                }
                const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
                if (chapterData && startVerse >= 1 && startVerse <= chapterData.verseCount) {
                    const ref =
                        endVerse && endVerse > startVerse && endVerse <= chapterData.verseCount
                            ? `${chapterData.bookName} ${chapterData.chapterNumber}:${startVerse}-${endVerse}`
                            : `${chapterData.bookName} ${chapterData.chapterNumber}:${startVerse}`
                    return {
                        match: { type: "scripture", content: ref, confidence: 96 },
                        kind: "goto_verse",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
            }
        }

        // 2a-range: Bare spoken range inside active chapter when ASR drops the word "verse" ("and then from ten to fifteen")
        if (parsedCurrent) {
            const bareFromRangeMatch = strippedClause.match(
                /\bfrom\s+(\d{1,3})\s*(?:[-–—]|to|through)\s*(\d{1,3})\b(?!\s*(?:things?|points?|years?|days?|weeks?|months?|hours?|minutes?|seconds?|times?|ways?|steps?|reasons?|people|persons?|men|women|percent|dollars?|cents?|naira|pounds?|euros?|am|pm|a\.m\.|p\.m\.|o'clock|old|grade|pages?|chapters?|hundred|thousand|million)\b)/iu
            )
            if (bareFromRangeMatch) {
                const startV = Number(bareFromRangeMatch[1])
                const endV = Number(bareFromRangeMatch[2])
                const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
                if (chapterData && startV >= 1 && endV > startV && endV <= chapterData.verseCount) {
                    return {
                        match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:${startV}-${endV}`, confidence: 96 },
                        kind: "goto_verse",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
            }
        }

        // 2b. Conversational next / continuation verse ("continue", "next", "next verse", "keep reading", "read on", "move on", etc.)
        if (parsedCurrent) {
            const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
            const multiNextMatch = strippedClause.match(/^(?:next|skip)\s+(\d+)\s+verses?(?:\s+please)?$/iu)
            const isExplicitNextCmd =
                /(?:^|\b(?:go\s+to|move\s+to|show|give\s+me|read|pull\s+up|see|to)\s+(?:the\s+)?)(?:next\s+(?:verse|one|1|line)|following\s+verse|verse\s+after)\b/iu.test(
                    strippedClause
                ) ||
                /^(?:(?:hello|hi|hey|okay|ok|so|now|and|well)\s+)?(?:next(?:\s+(?:verse|one|1|line))?|the\s+next\s+(?:verse|one|1)|following\s+verse|verse\s+after|continue(?:\s+reading)?|keep\s+(?:reading|going)|read\s+(?:on|further)|go\s+(?:on|forward|ahead)|move\s+(?:on|forward)|carry\s+on|proceed|follow\s+on|scroll\s+down|after\s+that)(?:\s+please)?$/iu.test(
                    strippedClause
                )
            const stepBy = multiNextMatch ? Math.min(10, Math.max(1, Number(multiNextMatch[1]))) : isExplicitNextCmd ? 1 : 0
            const baseVerse = parsedCurrent.endVerse ?? parsedCurrent.verse
            if (chapterData && stepBy > 0 && baseVerse + stepBy <= chapterData.verseCount) {
                return {
                    match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:${baseVerse + stepBy}`, confidence: 96 },
                    kind: "next_verse",
                    isContextual: true,
                    bypassCooldown: true,
                    consumedKey: this.nextKey(utteranceId, "next_verse", cmdOccurrenceCounts),
                    utteranceId,
                    rawText,
                    refNormalizedText,
                    settledByTimer: false
                }
            }
        }

        // 2b-prev. Recall vs step-back previous verse
        if (
            referenceHistory.length >= 2 &&
            /^(?:go\s+back\s+to\s+(?:that|the\s+(?:previous|last))\s+(?:verse|scripture|passage)|back\s+to\s+that\s+verse|same\s+verse|that\s+verse\s+again|repeat\s+that\s+verse|previous\s+(?:scripture|passage))(?:\s+please)?$/iu.test(
                strippedClause
            )
        ) {
            const prior = referenceHistory.slice().reverse().find((r) => r !== currentlyOutputted)
            if (prior) {
                return {
                    match: { type: "scripture", content: prior, confidence: 96 },
                    kind: "back_to_previous",
                    isContextual: true,
                    bypassCooldown: true,
                    consumedKey: this.nextKey(utteranceId, "back_to_previous", cmdOccurrenceCounts),
                    utteranceId,
                    rawText,
                    refNormalizedText,
                    settledByTimer: false
                }
            }
        }

        if (
            parsedCurrent &&
            (/(?:^|\b(?:go\s+to|move\s+to|show|give\s+me|read|go\s+back\s+to|take\s+me\s+back\s+to)\s+(?:the\s+)?)(?:previous\s+verse|prior\s+verse|preceding\s+verse|(?:the\s+)?verse\s+before(?:\s+that)?|(?:one|1)\s+verse\s+back|back\s+(?:a|one|1)\s+verse)\b/iu.test(
                strippedClause
            ) ||
                /^(?:(?:okay|ok|now|please)\s+)?(?:previous(?:\s+verse)?|prior\s+verse|preceding\s+verse|(?:the\s+)?verse\s+before(?:\s+that)?|back\s+up(?:\s+(?:a|one)\s+verse)?|step\s+back|one\s+verse\s+back|one\s+back|back\s+(?:one|a)\s+verse|go\s+back(?:\s+(?:a\s+verse|one))?|take\s+it\s+back|rewind|before\s+that)(?:\s+please)?$/iu.test(
                    strippedClause
                ))
        ) {
            const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
            const targetVerse = parsedCurrent.verse - 1
            if (chapterData && targetVerse >= 1) {
                return {
                    match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:${targetVerse}`, confidence: 96 },
                    kind: "prev_verse",
                    isContextual: true,
                    bypassCooldown: true,
                    consumedKey: this.nextKey(utteranceId, "prev_verse", cmdOccurrenceCounts),
                    utteranceId,
                    rawText,
                    refNormalizedText,
                    settledByTimer: false
                }
            }
        }

        // 2c. Conversational chapter step ("next chapter" / "chapter up" / "previous chapter" / "chapter back" / "go to chapter 2" / "chapter 5")
        if (
            parsedCurrent &&
            (/(?:^|\b(?:go\s+to|move\s+to|turn\s+to|jump\s+to|skip\s+to|show|read)\s+(?:the\s+)?)(?:next\s+chapter|following\s+chapter|chapter\s+after)\b/iu.test(strippedClause) ||
                /^(?:next\s+chapter|following\s+chapter|chapter\s+up|chapter\s+after)(?:\s+please)?$/iu.test(strippedClause))
        ) {
            const targetChap = parsedCurrent.chapter + 1
            const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${targetChap}`)
            if (chapterData && chapterData.verseCount >= 1) {
                return {
                    match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:1`, confidence: 96 },
                    kind: "next_chapter",
                    isContextual: true,
                    bypassCooldown: true,
                    consumedKey: this.nextKey(utteranceId, "next_chapter", cmdOccurrenceCounts),
                    utteranceId,
                    rawText,
                    refNormalizedText,
                    settledByTimer: false
                }
            }
        }

        if (
            parsedCurrent &&
            (/(?:^|\b(?:go\s+(?:back\s+)?to|move\s+(?:back\s+)?to|turn\s+back\s+to|show|read)\s+(?:the\s+)?)(?:previous\s+chapter|prior\s+chapter|last\s+chapter|chapter\s+before|back\s+(?:a|one|1)\s+chapter)\b/iu.test(
                strippedClause
            ) ||
                /^(?:previous\s+chapter|prior\s+chapter|last\s+chapter|chapter\s+(?:down|before|back)|back\s+(?:a|one|1)\s+chapter|go\s+back\s+(?:a|one|1)\s+chapter)(?:\s+please)?$/iu.test(
                    strippedClause
                ))
        ) {
            const targetChap = parsedCurrent.chapter - 1
            const chapterData = targetChap >= 1 ? cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${targetChap}`) : undefined
            if (chapterData && chapterData.verseCount >= 1) {
                return {
                    match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:1`, confidence: 96 },
                    kind: "prev_chapter",
                    isContextual: true,
                    bypassCooldown: true,
                    consumedKey: this.nextKey(utteranceId, "prev_chapter", cmdOccurrenceCounts),
                    utteranceId,
                    rawText,
                    refNormalizedText,
                    settledByTimer: false
                }
            }
        }

        const chapterNavRegex = new RegExp(`\\b(?:${CHAPTER_PATTERN})\\s*(\\d+)(?:\\s+(?:${VERSE_PATTERN})\\s*(\\d+)(?:\\s*(?:[-–—]|to|through)\\s*(\\d+))?)?\\b`, "giu")
        const chapterNavMatches = Array.from(strippedClause.matchAll(chapterNavRegex))
        if (parsedCurrent && chapterNavMatches.length > 0) {
            for (let ci = chapterNavMatches.length - 1; ci >= 0; ci--) {
                const cm = chapterNavMatches[ci]
                const mIdx = cm.index ?? 0
                const prefix = strippedClause.slice(0, mIdx)
                const hasCue = CONVERSATIONAL_FOCUS_CUE_RE.test(strippedClause)
                const isStandaloneShort = strippedClause.replace(/^(?:hello|hi|hey|okay|ok|alright|so|now|and|well|please)\s+/iu, "").trim().length <= cm[0].length + 14
                if (!hasCue && (PROSE_ANALYTICAL_VERSE_VETO_RE.test(strippedClause) || /\b(?:in|from|on|by|about)\s+$/iu.test(prefix) || !isStandaloneShort)) {
                    continue
                }

                const chap = Number(cm[1])
                const verse = cm[2] ? Number(cm[2]) : 1
                const verseEnd = cm[3] ? Number(cm[3]) : undefined
                if (!cm[2] && chap === parsedCurrent.chapter && parsedCurrent.verse >= 2 && !EXPLICIT_RESET_TO_V1_RE.test(strippedClause)) {
                    continue
                }
                const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${chap}`)
                if (chapterData && verse >= 1 && verse <= chapterData.verseCount) {
                    const ref =
                        verseEnd && verseEnd > verse && verseEnd <= chapterData.verseCount
                            ? `${chapterData.bookName} ${chapterData.chapterNumber}:${verse}-${verseEnd}`
                            : `${chapterData.bookName} ${chapterData.chapterNumber}:${verse}`
                    return {
                        match: { type: "scripture", content: ref, confidence: 96 },
                        kind: "goto_chapter",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_chapter", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
            }
        }

        // 2d. Contextual book-less "18:2" or "18 verse 2" within parsedCurrent.book (clock-time & unknown-book vetoed)
        if (parsedCurrent && !CLOCK_TIME_VETO_RE.test(strippedClause)) {
            const booklessColonOrVerseMatch =
                strippedClause.match(/(?:^|[\s,(])(\d{1,3})\s*[:]\s*(\d{1,3})(?:\s*(?:[-–—]|to|through)\s*(\d{1,3}))?(?=$|[\s.,;!?)])/u) ||
                strippedClause.match(new RegExp(`\\b(\\d{1,3})\\s+(?:${VERSE_PATTERN})\\s+(\\d{1,3})(?:\\s*(?:[-–—]|to|through)\\s*(\\d{1,3}))?\\b`, "iu"))
            if (booklessColonOrVerseMatch) {
                const matchOffset = booklessColonOrVerseMatch.index ?? 0
                const beforeMatch = strippedClause.slice(0, matchOffset).trim()
                const prevWord = beforeMatch.split(/\s+/).pop()?.replace(/[^a-zA-Z]/g, "").toLowerCase() || ""
                const SAFE_BOOKLESS_PRECEDERS = /^(?:chapter|chap|ch|in|at|to|from|read|reading|see|look|and|then|so|now|or|on|verse|ver|v|vs|go|turn|jump|move|back|open|check|point|number|us|me|tells|says|reads|gives|here|there|where|then)$/i
                const blockedByUnrecognizedBook = prevWord.length >= 4 && !SAFE_BOOKLESS_PRECEDERS.test(prevWord)
                if (!blockedByUnrecognizedBook) {
                    const chap = Number(booklessColonOrVerseMatch[1])
                    const vStart = Number(booklessColonOrVerseMatch[2])
                    const vEnd = booklessColonOrVerseMatch[3] ? Number(booklessColonOrVerseMatch[3]) : undefined
                    const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${chap}`)
                    if (chapterData && vStart >= 1 && vStart <= chapterData.verseCount) {
                        const ref =
                            vEnd && vEnd > vStart && vEnd <= chapterData.verseCount
                                ? `${chapterData.bookName} ${chapterData.chapterNumber}:${vStart}-${vEnd}`
                                : `${chapterData.bookName} ${chapterData.chapterNumber}:${vStart}`
                        return {
                            match: { type: "scripture", content: ref, confidence: 95 },
                            kind: "goto_chapter",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: this.nextKey(utteranceId, "goto_chapter", cmdOccurrenceCounts),
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                }
            }
        }

        // 2e. Contextual positional bounds ("first verse", "top of the chapter", "last verse", "end of the chapter")
        if (parsedCurrent && strippedWords <= 6) {
            const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
            if (chapterData) {
                if (/^(?:(?:the\s+)?(?:first|1st|1)\s+verse|(?:the\s+)?top\s+of\s+(?:the\s+)?chapter|beginning\s+of\s+(?:the\s+)?chapter)$/iu.test(strippedClause)) {
                    return {
                        match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:1`, confidence: 96 },
                        kind: "goto_verse",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
                if (/^(?:(?:the\s+)?(?:last|final)\s+verse|(?:the\s+)?end\s+of\s+(?:the\s+)?chapter)$/iu.test(strippedClause) && chapterData.verseCount >= 1) {
                    return {
                        match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:${chapterData.verseCount}`, confidence: 96 },
                        kind: "goto_verse",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
            }
        }

        // 3. Clause-scoped bare numbers & framed verse cues ("19.", "15", "now 19", "read 15", "jump to 22", "19 please")
        if (parsedCurrent && strippedWords <= 4 && !FOLLOWING_NOUN_VETO_RE.test(followingText) && !FOLLOWING_NOUN_VETO_RE.test(strippedClause)) {
            const bareOrRange = strippedClause.match(/^(\d{1,3})(?:\s*(?:[-–—]|to|through|and)\s*(\d{1,3}))?$/iu)
            const prefixCued =
                !bareOrRange &&
                strippedClause.match(
                    /^(?:hello|hi|hey|okay|ok|alright|well|now|and|then|so|in|at|to|number|no\.?|read|reading|see|look\s+at|check|go\s+(?:back\s+|down\s+|up\s+)?to|back\s+to|jump\s+(?:down\s+|back\s+|up\s+)?to|down\s+to|up\s+to|drop\s+(?:down\s+)?to|skip\s+to|move\s+(?:back\s+|down\s+|up\s+|on\s+)?to|turn\s+to|show(?:\s+me|\s+us)?|give\s+(?:me|us)|pull\s+up|bring\s+up|put\s+up|open(?:\s+to)?|let'?s\s+(?:read|see|look\s+at|go\s+to))+\s+(\d{1,3})(?:\s*(?:[-–—]|to|through|and)\s*(\d{1,3}))?(?:\s+(?:please|now))?$/iu
                )
            const suffixCued =
                !bareOrRange &&
                !prefixCued &&
                strippedClause.match(/^(\d{1,3})(?:\s*(?:[-–—]|to|through|and)\s*(\d{1,3}))?\s+(?:please|now|says|reads|read|goes|tells\s+us)$/iu)

            const numMatch = bareOrRange || prefixCued || suffixCued
            if (numMatch && !CLOCK_TIME_VETO_RE.test(strippedClause)) {
                let startVerse = Number(numMatch[1])
                const endVerse = numMatch[2] ? Number(numMatch[2]) : undefined
                if (startVerse === 1 && endVerse === 12 && /\band\b/iu.test(strippedClause)) {
                    startVerse = 11
                }
                if (startVerse === 1 && parsedCurrent.verse >= 10 && parsedCurrent.verse <= 19 && !EXPLICIT_RESET_TO_V1_RE.test(strippedClause)) {
                    return null
                }
                const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
                if (chapterData && startVerse >= 1 && startVerse <= chapterData.verseCount && startVerse !== parsedCurrent.verse) {
                    const ref =
                        endVerse && endVerse > startVerse && endVerse <= chapterData.verseCount
                            ? `${chapterData.bookName} ${chapterData.chapterNumber}:${startVerse}-${endVerse}`
                            : `${chapterData.bookName} ${chapterData.chapterNumber}:${startVerse}`
                    return {
                        match: { type: "scripture", content: ref, confidence: 96 },
                        kind: "goto_verse",
                        isContextual: true,
                        bypassCooldown: true,
                        consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                        utteranceId,
                        rawText,
                        refNormalizedText,
                        settledByTimer: false
                    }
                }
            }
        }

        // 3b. Prose-embedded bare number confirmation: promote ONLY if target verse's actual words match spoken context
        if (parsedCurrent && strippedWords > 4 && !PROSE_ANALYTICAL_VERSE_VETO_RE.test(strippedClause) && !CLOCK_TIME_VETO_RE.test(strippedClause)) {
            const tailWindow = strippedClause.slice(-110)
            const tailNums = Array.from(tailWindow.matchAll(/\b(\d{1,3})\b/g))
            const chapterData = cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)
            if (chapterData) {
                for (let ni = tailNums.length - 1; ni >= Math.max(0, tailNums.length - 3); ni--) {
                    const tailNum = tailNums[ni]
                    const after = tailWindow.slice((tailNum.index ?? 0) + tailNum[0].length)
                    const targetVerse = Number(tailNum[1])
                    if (
                        !FOLLOWING_NOUN_VETO_RE.test(after) &&
                        !FOLLOWING_NOUN_VETO_RE.test(followingText) &&
                        targetVerse >= 1 &&
                        targetVerse <= chapterData.verseCount &&
                        targetVerse !== parsedCurrent.verse &&
                        detector.verifyVerseWordOverlap(parsedCurrent.book, parsedCurrent.chapter, targetVerse, rawText)
                    ) {
                        return {
                            match: { type: "scripture", content: `${chapterData.bookName} ${chapterData.chapterNumber}:${targetVerse}`, confidence: 92 },
                            kind: "goto_verse",
                            isContextual: true,
                            bypassCooldown: true,
                            consumedKey: this.nextKey(utteranceId, "goto_verse", cmdOccurrenceCounts),
                            utteranceId,
                            rawText,
                            refNormalizedText,
                            settledByTimer: false
                        }
                    }
                }
            }
        }

        return null
    }

    private getStabilityHold(
        clause: string,
        fullRefText: string,
        decision: FastScriptureDecision,
        cacheData: BibleCacheData,
        parsedCurrent: { book: string; chapter: number; verse: number } | null,
        baseSettleMs: number
    ): number {
        // Strip trailing STT punctuation & TinyASR pause ellipsis ("Isaiah 46.", "1 Peter 3…") so punctuation never forces premature :1/:4 stubs mid-citation
        const normalizedTail = fullRefText.trim().replace(/[.,;!?…]+$/u, "")
        const numMatch = normalizedTail.match(TRAILING_NUMBER_AT_END_RE)
        if (!numMatch) return 0

        const trailingNum = Number(numMatch[1])
        const parsedRef = parseBookChapterVerse(decision.match.content)
        if (!parsedRef) return 0

        // 1. Hold relative verse cue ONLY when trailing digit can prefix a larger verse in this chapter (e.g. "1" -> "19"), never stall on "19" in 37-verse chapter
        if (decision.kind === "goto_verse") {
            const maxVerse = parsedCurrent ? cacheData.referenceIndex.get(`${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`)?.verseCount || parsedRef.verse : parsedRef.verse
            if (isAmbiguousGrowingNumber(trailingNum, maxVerse)) return baseSettleMs
            return 0
        }

        // 2. Chapter-only reference ending on the chapter number ("Psalm 1", "Isaiah chapter 46")
        // Hold for settleMs so streaming STT has time to deliver "verse N" before committing ":1"
        const chapterData = cacheData.referenceIndex.get(`${parsedRef.book.toLowerCase()} ${parsedRef.chapter}`)
        const isChapterOnly = !/:/.test(clause) && !new RegExp(`\\b(?:${VERSE_PATTERN})\\b`, "iu").test(clause)
        if (isChapterOnly) {
            return baseSettleMs
        }

        // 3. Explicit Book Chapter:Verse ending right on the verse digits ("John 3:1", "Isaiah 46 verse 1")
        if (chapterData && isAmbiguousGrowingNumber(trailingNum, chapterData.verseCount)) {
            return baseSettleMs
        }

        return 0
    }
}

export function getConfidenceCutoff(confidence: ConfidenceLevels): number {
    if (confidence === "highest") return 95
    if (confidence === "high") return 75
    if (confidence === "medium") return 50
    return 100
}

/**
 * Splits a multi-verse scripture range (e.g. "John 5:1-2") so live projection displays
 * ONLY the starting verse first ("John 5:1") without compressing multiple verses onto one slide.
 */
export function splitRangeForInitialDisplay(ref: string): { displayRef: string; rangeEnd?: number } {
    const m = ref.trim().match(/^(.+?\s+\d+):(\d+)-(\d+)$/)
    if (!m) return { displayRef: ref }
    return { displayRef: `${m[1]}:${m[2]}`, rangeEnd: Number(m[3]) }
}

/**
 * Pure Auto-Play Decision Function shared by AiManager and Vitest:
 * Enforces autoPresentContextual (default true whenever Auto-Present is enabled;
 * disabling it turns on Armed queue-only preview), confidence cutoffs, and 15s per-ref cooldown.
 */
export function evaluateAutoPlayPolicy(
    match: MatchResult,
    scriptureSettings: { confidence?: ConfidenceLevels; autoPresentContextual?: boolean; autoPlayContextual?: boolean } | undefined,
    opts: { isContextual?: boolean; bypassCooldown?: boolean; nowMs?: number } = {},
    recentAutoRefs?: Map<string, number>,
    targetBibleId = "",
    sameRefCooldownMs = 15000
): boolean {
    if (match.type !== "scripture") return false
    if (match.scriptureIsNewTranslation) return false
    if (match.confidence <= 50) return false

    const confidence = scriptureSettings?.confidence || "ask"
    if (confidence === "ask") return false

    const autoPresentContextual = scriptureSettings?.autoPresentContextual ?? scriptureSettings?.autoPlayContextual ?? true
    if (opts.isContextual && !autoPresentContextual) return false

    if (recentAutoRefs && !opts.bypassCooldown) {
        const refKey = `${targetBibleId}::${match.content.toLowerCase()}`
        const lastProjectedAt = recentAutoRefs.get(refKey) || 0
        if (lastProjectedAt > 0 && (opts.nowMs ?? Date.now()) - lastProjectedAt < sameRefCooldownMs) return false
    }

    const rawCutoff = getConfidenceCutoff(confidence)
    // Spoken verse content/word matches typically score 80–95 when strongly quoted; honor Auto-Present
    // while keeping weaker topical matches in the Detection Queue.
    const effectiveCutoff = match.scriptureMatchType === "content" ? Math.min(rawCutoff, confidence === "highest" ? 80 : confidence === "high" ? 72 : 55) : rawCutoff
    // Allow boundary match (95+ highest, 75+ high, 50+ medium) so explicit 95-100% detections always auto-present instantly!
    return match.confidence >= effectiveCutoff
}

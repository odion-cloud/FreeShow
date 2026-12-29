import type { MatchResult } from "../../../types/ai/Ai"
import type { BibleCacheData } from "./BibleCacheManager"
import { normalizeNumbers } from "./numbers"

function tokenizeForCollisionScore(text: string): string[] {
    if (!text || typeof text !== "string") return []
    return text
        .toLowerCase()
        .replace(/['’`\-_]/g, " ")
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .split(/\s+/)
        .filter((w) => w.length > 1)
}

export function scoreSpokenWordsAgainstRef(
    cache: BibleCacheData,
    ref: string,
    spokenText: string
): { matchedDistinctive: number; matchedIdf: number } {
    const verseId = cache.verseToIdMap?.get(ref.trim().toLowerCase())
    if (verseId === undefined || !spokenText) return { matchedDistinctive: 0, matchedIdf: 0 }

    const recentWords = tokenizeForCollisionScore(spokenText).slice(-28)
    if (recentWords.length < 2) return { matchedDistinctive: 0, matchedIdf: 0 }

    const spokenWordIds = new Set<number>()
    for (const w of recentWords) {
        const wid = cache.vocabToIdMap?.get(w)
        if (wid !== undefined) spokenWordIds.add(wid)
    }
    if (!spokenWordIds.size) return { matchedDistinctive: 0, matchedIdf: 0 }

    const tokStart = cache.verseTokensOffsets[verseId]
    const tokEnd = cache.verseTokensOffsets[verseId + 1]
    const seen = new Set<number>()
    let matchedDistinctive = 0
    let matchedIdf = 0

    for (let t = tokStart; t < tokEnd; t++) {
        const wid = cache.verseTokens[t]
        if (seen.has(wid)) continue
        seen.add(wid)
        if (spokenWordIds.has(wid)) {
            const idf = cache.wordIdf[wid] || 1
            matchedIdf += idf
            if (idf >= 2.0) matchedDistinctive++
        }
    }

    return { matchedDistinctive, matchedIdf }
}

/**
 * Bidirectional acoustic/phonetic book collision clusters across accents
 * (e.g. "Exodus" <-> "Esther" <-> "Ezra", "Isaiah" <-> "Hosea").
 */
const COLLISION_CLUSTERS: string[][] = [
    ["Exodus", "Esther", "Ezra"],
    ["Galatians", "Colossians"],
    ["Isaiah", "Hosea"],
    ["Psalms", "James"],
    ["Jonah", "John"],
    ["Job", "Jude"],
    ["Philippians", "Philemon"]
]

const COLLISION_MAP = new Map<string, string[]>()
for (const group of COLLISION_CLUSTERS) {
    for (const book of group) {
        COLLISION_MAP.set(
            book.toLowerCase(),
            group.filter((other) => other.toLowerCase() !== book.toLowerCase())
        )
    }
}

const BOOK_PRIOR_TTL_MS = 10 * 60 * 1000 // 10-minute decaying sermon book context
const BOOK_PRIOR_HALF_LIFE_MS = 4 * 60 * 1000

interface BookPriorEntry {
    book: string
    lastSeenAt: number
    weight: number
}

const sermonBookPriors = new Map<string, BookPriorEntry>()

export function resetBookPriors() {
    sermonBookPriors.clear()
}

export function getBookCollisions(bookName: string): string[] {
    const clean = bookName.trim().toLowerCase()
    if (clean === "psalm") return COLLISION_MAP.get("psalms") || []
    return COLLISION_MAP.get(clean) || []
}

function resolveCanonicalBookName(candidate: string, cacheData: BibleCacheData, chapter: number): string | null {
    const ch = cacheData.referenceIndex.get(`${candidate.toLowerCase()} ${chapter}`)
    if (ch) return ch.bookName
    if (candidate.toLowerCase() === "psalm") {
        return cacheData.referenceIndex.get(`psalms ${chapter}`)?.bookName || null
    }
    return null
}

/**
 * Records a detected or confirmed book in the 10-minute exponentially decaying sermon context.
 */
export function recordSermonBookPrior(bookName: string, weightIncrement = 1.0, now = Date.now()) {
    const key = bookName.trim().toLowerCase()
    if (!key) return
    const existing = sermonBookPriors.get(key)
    let decayed = 0
    if (existing && now - existing.lastSeenAt <= BOOK_PRIOR_TTL_MS) {
        const age = Math.max(0, now - existing.lastSeenAt)
        decayed = existing.weight * Math.pow(0.5, age / BOOK_PRIOR_HALF_LIFE_MS)
    }
    sermonBookPriors.set(key, {
        book: bookName.trim(),
        lastSeenAt: now,
        weight: Math.min(8, decayed + weightIncrement)
    })
}

export function getDecayedBookPriorScore(bookName: string, now = Date.now()): number {
    const entry = sermonBookPriors.get(bookName.trim().toLowerCase())
    if (!entry) return 0
    const age = now - entry.lastSeenAt
    if (age < 0 || age > BOOK_PRIOR_TTL_MS) return 0
    return entry.weight * Math.pow(0.5, age / BOOK_PRIOR_HALF_LIFE_MS)
}

/**
 * Layer 3a: Canonical Bounds Check.
 * If `(bookName chapter:verse)` exceeds canonical chapter or verse count
 * (e.g. "Esther 14:2" — Esther only has 10 chapters), heals automatically to a
 * canonically valid collision sibling ("Exodus 14:2").
 */
export function resolveCanonicalBoundsCollision(
    bookName: string,
    chapter: number,
    verse: number,
    cacheData: BibleCacheData
): { bookName: string; chapterNumber: number; verseCount: number; healedFrom?: string } | null {
    const directKey = `${bookName.toLowerCase()} ${chapter}`
    const direct = cacheData.referenceIndex.get(directKey)
    if (direct && verse >= 1 && verse <= direct.verseCount) {
        return { bookName: direct.bookName, chapterNumber: direct.chapterNumber, verseCount: direct.verseCount }
    }

    const collisions = getBookCollisions(bookName)
    for (const sibling of collisions) {
        const sibData = cacheData.referenceIndex.get(`${sibling.toLowerCase()} ${chapter}`)
        if (sibData && verse >= 1 && verse <= sibData.verseCount) {
            return {
                bookName: sibData.bookName,
                chapterNumber: sibData.chapterNumber,
                verseCount: sibData.verseCount,
                healedFrom: bookName
            }
        }
    }

    return null
}

export interface CollisionDisambiguationResult {
    match: MatchResult
    alternatives?: Array<{ content: string; label?: string; confidence?: number }>
    reason?: "verse_text" | "sermon_prior" | "same_utterance_anchor" | "canonical_bounds"
}

function formatRef(book: string, chapter: number, verse: number, endVerse?: number): string {
    return endVerse && endVerse > verse ? `${book} ${chapter}:${verse}-${endVerse}` : `${book} ${chapter}:${verse}`
}

/**
 * Layers 3 & 4 Collision Resolver:
 * Evaluates canonical validity, live 3-6 spoken-word verse confirmation against BibleCacheManager,
 * 10-minute sermon book priors, and ASR token confidence to pick the sharpest candidate and surface
 * a 1-click runner-up chip for borderline collision pairs (e.g. Exodus 1:2 vs Esther 1:2).
 */
export function disambiguateReferenceCollision(params: {
    match: MatchResult
    rawText: string
    cacheData: BibleCacheData
    asrConfidence?: number
    now?: number
}): CollisionDisambiguationResult {
    const { match, rawText, cacheData, asrConfidence, now = Date.now() } = params
    if (match.type !== "scripture") return { match }

    const parsed = match.content.trim().match(/^(.+?)\s+(\d+):(\d+)(?:-(\d+))?$/)
    if (!parsed) return { match }

    const primaryBook = parsed[1].trim()
    const chapter = parseInt(parsed[2], 10)
    const verse = parseInt(parsed[3], 10)
    const endVerse = parsed[4] ? parseInt(parsed[4], 10) : undefined

    const siblings = getBookCollisions(primaryBook)
    if (!siblings.length) {
        recordSermonBookPrior(primaryBook, 1.0, now)
        return { match }
    }

    const validSiblings = siblings
        .map((sib) => {
            const canonical = resolveCanonicalBookName(sib, cacheData, chapter)
            if (!canonical) return null
            const chData = cacheData.referenceIndex.get(`${canonical.toLowerCase()} ${chapter}`)
            if (!chData || verse < 1 || verse > chData.verseCount) return null
            return canonical
        })
        .filter((s): s is string => Boolean(s))

    if (!validSiblings.length) {
        recordSermonBookPrior(primaryBook, 1.0, now)
        return { match }
    }

    const primaryRef = formatRef(primaryBook, chapter, verse, endVerse)

    // 1. Live 3-6 spoken-word verse-text confirmation against BibleCacheData
    const primaryWordsScore = scoreSpokenWordsAgainstRef(cacheData, primaryRef, rawText)
    let bestSiblingByText: { book: string; ref: string; score: { matchedDistinctive: number; matchedIdf: number } } | null = null
    for (const sib of validSiblings) {
        const sibRef = formatRef(sib, chapter, verse, endVerse)
        const sibScore = scoreSpokenWordsAgainstRef(cacheData, sibRef, rawText)
        if (!bestSiblingByText || sibScore.matchedIdf > bestSiblingByText.score.matchedIdf) {
            bestSiblingByText = { book: sib, ref: sibRef, score: sibScore }
        }
    }

    if (
        bestSiblingByText &&
        bestSiblingByText.score.matchedDistinctive >= 3 &&
        bestSiblingByText.score.matchedDistinctive >= primaryWordsScore.matchedDistinctive + 2 &&
        bestSiblingByText.score.matchedIdf >= primaryWordsScore.matchedIdf + 4.0
    ) {
        recordSermonBookPrior(bestSiblingByText.book, 1.8, now)
        return {
            match: { ...match, content: bestSiblingByText.ref, confidence: Math.max(match.confidence, 96) },
            alternatives: [{ content: primaryRef, label: primaryRef, confidence: Math.max(70, match.confidence - 12) }],
            reason: "verse_text"
        }
    }

    if (primaryWordsScore.matchedDistinctive >= 3 && (!bestSiblingByText || primaryWordsScore.matchedIdf >= bestSiblingByText.score.matchedIdf + 4.0)) {
        recordSermonBookPrior(primaryBook, 1.8, now)
        return { match }
    }

    // 2. Check if the same utterance explicitly contains a strong collision sibling with a clean anchor
    //    (e.g., "... Exodus chapter one verse two. Esther, chapter one, bist du?")
    const rawNormalized = normalizeNumbers(rawText).toLowerCase()
    const explicitAnchorSib = validSiblings.find((sib) =>
        new RegExp(`\\b${sib.toLowerCase()}\\s+(?:chapter\\s+)?${chapter}\\s*(?::|verse)\\s*${verse}\\b`, "i").test(rawNormalized)
    )
    if (explicitAnchorSib) {
        const sibRef = formatRef(explicitAnchorSib, chapter, verse, endVerse)
        recordSermonBookPrior(explicitAnchorSib, 1.3, now)
        return {
            match: { ...match, content: sibRef },
            alternatives: [{ content: primaryRef, label: primaryRef, confidence: Math.max(68, match.confidence - 10) }],
            reason: "same_utterance_anchor"
        }
    }

    // 3. 10-minute decaying Sermon Book Prior (+ optional low ASR token confidence)
    const primaryPrior = getDecayedBookPriorScore(primaryBook, now)
    let bestPriorSib: { book: string; score: number } | null = null
    for (const sib of validSiblings) {
        const s = getDecayedBookPriorScore(sib, now)
        if (s > 0 && (!bestPriorSib || s > bestPriorSib.score)) {
            bestPriorSib = { book: sib, score: s }
        }
    }

    const lowAsr = asrConfidence !== undefined && asrConfidence < 78
    if (bestPriorSib && bestPriorSib.score > primaryPrior + (lowAsr ? 0.35 : 0.75)) {
        const sibRef = formatRef(bestPriorSib.book, chapter, verse, endVerse)
        recordSermonBookPrior(bestPriorSib.book, 0.7, now)
        return {
            match: { ...match, content: sibRef },
            alternatives: [{ content: primaryRef, label: primaryRef, confidence: Math.max(70, match.confidence - 10) }],
            reason: "sermon_prior"
        }
    }

    // Record primary detection; expose 1-click runner-up chip for borderline collision pairs
    recordSermonBookPrior(primaryBook, lowAsr ? 0.65 : 1.0, now)
    const topRunnerUp = validSiblings[0]
    const shouldSurfaceRunnerUp = lowAsr || match.confidence < 94 || Boolean(bestPriorSib)
    if (topRunnerUp && shouldSurfaceRunnerUp) {
        const runnerRef = formatRef(topRunnerUp, chapter, verse, endVerse)
        return {
            match,
            alternatives: [{ content: runnerRef, label: runnerRef, confidence: Math.max(68, match.confidence - 8) }]
        }
    }

    return { match }
}

import type { MatchResult } from "../../../types/ai/Ai"
import type { BibleCacheData } from "./BibleCacheManager"
import { normalizeMishearings, normalizeMishearingsForReference } from "./mishearings"
import { normalizeNumbers } from "./numbers"
import { resolveCanonicalBoundsCollision } from "./collisionResolver"
import { correctTheologicalTerms, parseEnglishBcvReferences } from "./phoneticCorrector"
import { matchCommonBiblicalPhrase, normalizePhraseWindow } from "./commonBiblicalPhrases"
import { normalizeBookName, RANGE_PATTERN, VERSE_PATTERN } from "./referenceDictionary"
import { normalizeReferences } from "./references"
import { lookupFuzzyVocabMatch } from "./biblePhoneticIndex"

const AMBIGUOUS_BOOK_NAMES = new Set(["mark", "job", "acts", "ruth", "judge", "judges", "numbers", "proverbs", "song", "songs", "kings"])
const SERMON_REF_CUE_RE = /\b(read|reading|turn|open|look|scripture|scriptures|bible|verse|verses|chapter|book of|gospel|epistle|letter|psalm|text|passage|found in|quoted in)\b/i
const MAX_CONTENT_CACHE_ENTRIES = 256

export class BibleSearchDetector {
    private contentResultCache = new Map<string, MatchResult | null>()

    constructor(private cacheData: BibleCacheData) {}

    public findReferenceMatch(cleanInput: string, spokenText?: string): MatchResult | null {
        if (this.cacheData.refRegex) {
            const globalRegex = new RegExp(this.cacheData.refRegex.source, "giu")
            const matches = Array.from(cleanInput.matchAll(globalRegex))

            for (let i = matches.length - 1; i >= 0; i--) {
                const refMatch = matches[i]
                const matchIndex = refMatch.index ?? 0
                const matchLength = refMatch[0].length

                if (cleanInput.length - (matchIndex + matchLength) > 120) continue

                const matchedBookName = normalizeBookName(refMatch[1])

                const chapterNum = parseInt(refMatch[2], 10)
                const startVerseNum = refMatch[3] ? parseInt(refMatch[3], 10) : undefined
                const endVerseNum = refMatch[4] ? parseInt(refMatch[4], 10) : undefined

                // Guard ambiguous everyday words ("mark 2", "job 1", "acts 3") unless explicit scripture punctuation or sermon cue exists
                if (!startVerseNum && AMBIGUOUS_BOOK_NAMES.has(matchedBookName.toLowerCase()) && !/:|\bch(?:apter)?\.?\b|\bv(?:erse)?\.?\b/i.test(refMatch[0])) {
                    const contextSlice = cleanInput.slice(Math.max(0, matchIndex - 60), Math.min(cleanInput.length, matchIndex + matchLength + 20))
                    if (!SERMON_REF_CUE_RE.test(contextSlice)) continue
                }

                const refKey = `${matchedBookName.toLowerCase()} ${chapterNum}`
                const chapterData = this.cacheData.referenceIndex.get(refKey)
                const healed =
                    !chapterData || (startVerseNum && startVerseNum > chapterData.verseCount)
                        ? resolveCanonicalBoundsCollision(matchedBookName, chapterNum, startVerseNum || 1, this.cacheData)
                        : null
                const resolvedChapter = healed || (chapterData ? { bookName: chapterData.bookName, chapterNumber: chapterData.chapterNumber, verseCount: chapterData.verseCount } : null)
                if (!resolvedChapter) continue

                if (!startVerseNum) {
                    if (resolvedChapter.verseCount < 1) continue
                    const priorBeforeBook = cleanInput.slice(Math.max(0, matchIndex - 60), matchIndex)
                    const hasExplicitChapterCue = /\bch(?:apter)?\.?\b/i.test(refMatch[0]) || SERMON_REF_CUE_RE.test(priorBeforeBook)
                    return {
                        type: "scripture",
                        content: `${resolvedChapter.bookName} ${resolvedChapter.chapterNumber}:1`,
                        confidence: healed ? 89 : hasExplicitChapterCue ? 96 : 86
                    }
                }

                if (startVerseNum < 1 || startVerseNum > resolvedChapter.verseCount) continue

                let referenceContent = `${resolvedChapter.bookName} ${resolvedChapter.chapterNumber}:${startVerseNum}`
                if (endVerseNum && endVerseNum > startVerseNum) {
                    referenceContent += `-${endVerseNum}`
                }

                return {
                    type: "scripture",
                    content: referenceContent,
                    confidence: healed ? 96 : 98
                }
            }
        }

        const missingChap = this.findBookMissingChapterVerseMatch(cleanInput, spokenText || cleanInput)
        if (missingChap) return missingChap

        // Fallback to English BCV parser for multi-word books ("Song of Solomon"), single-chapter books ("Jude 24", "Philemon 6"), ranges, and complex reversed forms
        const bcvMatches = parseEnglishBcvReferences(cleanInput, this.cacheData)
        for (let i = bcvMatches.length - 1; i >= 0; i--) {
            const m = bcvMatches[i]
            if (cleanInput.length - m.endIndex > 120) continue
            return {
                type: "scripture",
                content: m.ref,
                confidence: m.confidence
            }
        }

        return null
    }

    /**
     * Resolves "<Book> verse <N> ... <spoken words>" when the chapter was omitted or clipped by STT
     * (e.g. "Proverbs ver 7 Get wisdom" -> Proverbs 4:7, or single-chapter "Jude verse 24" -> Jude 1:24).
     */
    public findBookMissingChapterVerseMatch(cleanInput: string, spokenText: string = cleanInput): MatchResult | null {
        if (!cleanInput || !this.cacheData.bookNames?.length) return null
        const bookPattern = this.cacheData.bookNames
            .slice()
            .sort((a, b) => b.length - a.length)
            .map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))
            .join("|")
        if (!bookPattern) return null

        const bookVerseRe = new RegExp(
            `\\b(${bookPattern})\\b[\\s,]*(?:\\b(?:is|was|are|says?|tells?)\\b[\\s,]+)?(?:${VERSE_PATTERN})\\s*(\\d+)(?:\\s*(?:[-–—]|${RANGE_PATTERN})\\s*(\\d+))?\\b`,
            "giu"
        )
        const matches = Array.from(cleanInput.matchAll(bookVerseRe))
        if (!matches.length) return null

        const last = matches[matches.length - 1]
        const rawBook = last[1].trim().toLowerCase()
        const startVerse = Number(last[2])
        const endVerse = last[3] ? Number(last[3]) : undefined
        if (!Number.isFinite(startVerse) || startVerse < 1) return null

        const canonicalBook = this.cacheData.bookNames.find((b) => b.toLowerCase() === rawBook)
        if (!canonicalBook) return null

        const bookChapters: Array<{ chapterNumber: number; verseCount: number }> = []
        for (const info of this.cacheData.referenceIndex.values()) {
            if (info.bookName === canonicalBook) {
                bookChapters.push({ chapterNumber: info.chapterNumber, verseCount: info.verseCount })
            }
        }
        if (!bookChapters.length) return null

        if (bookChapters.length === 1) {
            const single = bookChapters[0]
            if (startVerse <= single.verseCount) {
                const content =
                    endVerse && endVerse > startVerse && endVerse <= single.verseCount
                        ? `${canonicalBook} ${single.chapterNumber}:${startVerse}-${endVerse}`
                        : `${canonicalBook} ${single.chapterNumber}:${startVerse}`
                return { type: "scripture", content, confidence: 96 }
            }
            return null
        }

        const matchEnd = (last.index ?? 0) + last[0].length
        const afterClause = cleanInput.slice(matchEnd).trim()
        const tailSource = afterClause.replace(/^\s*(?:een|1|in|er|um|uh)\b/gi, " ").replace(/\b(?:een|uh|um|er)\b/gi, " ").trim()
        const stopTokens = new Set(["the", "and", "that", "this", "for", "with", "his", "her", "your", "our", "all", "are", "was", "not"])
        const quoteTokens = this.tokenizeText(tailSource || spokenText).filter((t) => !stopTokens.has(t)).slice(-16)
        if (quoteTokens.length < 2) return null

        const quoteWordIds: number[] = []
        for (const tok of quoteTokens) {
            const wid = this.cacheData.vocabToIdMap.get(tok)
            if (wid !== undefined) quoteWordIds.push(wid)
        }
        if (quoteWordIds.length < 2) return null
        const quoteSet = new Set(quoteWordIds)

        const candidateVerses = [startVerse]
        if (startVerse >= 4 && startVerse <= 9 && /^\s*een\b/i.test(afterClause)) {
            candidateVerses.push(10 + startVerse)
        }

        let best: { chapter: number; verse: number; score: number; hits: number } | null = null
        let secondScore = 0

        for (const chap of bookChapters) {
            for (let vi = 0; vi < candidateVerses.length; vi++) {
                const v = candidateVerses[vi]
                if (v < 1 || v > chap.verseCount) continue
                const verseId = this.cacheData.verseToIdMap.get(`${canonicalBook.toLowerCase()} ${chap.chapterNumber}:${v}`)
                if (verseId === undefined) continue

                const tStart = this.cacheData.verseTokensOffsets[verseId]
                const tEnd = this.cacheData.verseTokensOffsets[verseId + 1]
                const seen = new Set<number>()
                let idfScore = 0
                let hits = 0
                let consecutiveHits = 0
                for (let t = tStart; t < tEnd; t++) {
                    const wid = this.cacheData.verseTokens[t]
                    if (quoteSet.has(wid) && !seen.has(wid)) {
                        seen.add(wid)
                        hits++
                        idfScore += this.cacheData.wordIdf[wid] || 1
                    }
                    if (t + 1 < tEnd) {
                        const nextWid = this.cacheData.verseTokens[t + 1]
                        for (let q = 0; q < quoteWordIds.length - 1; q++) {
                            if (quoteWordIds[q] === wid && quoteWordIds[q + 1] === nextWid) consecutiveHits++
                        }
                    }
                }
                if (hits < 2) continue
                const totalScore = idfScore + consecutiveHits * 2.5 - vi * 0.4
                if (!best || totalScore > best.score) {
                    secondScore = best ? best.score : secondScore
                    best = { chapter: chap.chapterNumber, verse: v, score: totalScore, hits }
                } else if (totalScore > secondScore) {
                    secondScore = totalScore
                }
            }
        }

        if (!best || best.score < 3.5) return null
        if (secondScore > 0 && best.score - secondScore < 0.8) return null

        const targetChap = bookChapters.find((c) => c.chapterNumber === best!.chapter)
        const content =
            endVerse && targetChap && endVerse > best.verse && endVerse <= targetChap.verseCount
                ? `${canonicalBook} ${best.chapter}:${best.verse}-${endVerse}`
                : `${canonicalBook} ${best.chapter}:${best.verse}`
        return { type: "scripture", content, confidence: 96 }
    }

    public findStandaloneVerseMatch(cleanInput: string, currentlyOutputted?: string | null): MatchResult | null {
        // Scope standalone "verse N" strictly to the latest sentence so an older sentence in a rolling overlap
        // (e.g. "Genesis 3:4. Ephesians 8, verse 9." or "Exodus 8:9. Give me chapter 3.") NEVER bleeds across "."!
        const sentenceParts = cleanInput
            .split(/[.!?;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        const latestSentence = sentenceParts[sentenceParts.length - 1] || cleanInput.trim()

        const verseRegex = new RegExp(`\\b(?:${VERSE_PATTERN})\\s*(\\d+)(?:\\s*(?:[-–—]|${RANGE_PATTERN})\\s*(\\d+))?\\b`, "giu")
        const matches = Array.from(latestSentence.matchAll(verseRegex))
        if (matches.length === 0) return this.findNextVerseCue(latestSentence, currentlyOutputted)

        for (let i = matches.length - 1; i >= 0; i--) {
            const match = matches[i]
            const matchIndex = match.index ?? 0
            const matchLength = match[0].length

            if (latestSentence.length - (matchIndex + matchLength) > 80) continue

            const startVerseNum = parseInt(match[1], 10)
            const endVerseNum = match[2] ? parseInt(match[2], 10) : undefined

            const priorText = latestSentence.slice(0, matchIndex)
            const inlineRef = this.findReferenceMatch(priorText)
            if (!inlineRef) {
                // If an out-of-bounds book name was spoken in this same sentence ("Ephesians 8, verse 9"), NEVER hijack onto currentlyOutputted!
                const mentionsAnyBook = this.cacheData.bookNames.some((b) =>
                    new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}\\b`, "iu").test(priorText)
                )
                if (mentionsAnyBook) continue
                // Guard standalone "verse N" from commentary ("in verse 3 Paul explains...") unless clause-anchored
                if (/\b(?:in|from|on|by|about|at|reads?|says?|quoting)\s+$/i.test(priorText)) continue
                if (!/(?:^|[.!?,;:\n]\s*|\b(?:and|now|then|so|please|let'?s|go\s+(?:back\s+)?to|jump\s+to|turn\s+to|read|open\s+to|back\s+to)\s+)$/i.test(priorText)) continue
            }
            const targetRef = inlineRef?.content || currentlyOutputted

            if (!targetRef) continue

            const parsedCurrent = this.parseReference(targetRef)
            if (!parsedCurrent) continue

            const refKey = `${parsedCurrent.book.toLowerCase()} ${parsedCurrent.chapter}`
            const chapterData = this.cacheData.referenceIndex.get(refKey)

            if (!chapterData || startVerseNum < 1 || startVerseNum > chapterData.verseCount) continue

            let referenceContent = `${chapterData.bookName} ${chapterData.chapterNumber}:${startVerseNum}`
            if (endVerseNum && endVerseNum > startVerseNum) {
                referenceContent += `-${endVerseNum}`
            }

            const isSequential = startVerseNum === parsedCurrent.verse + 1

            return {
                type: "scripture",
                content: referenceContent,
                confidence: isSequential ? 85 : 80
            }
        }

        return null
    }

    private tokenizeText(text: string): string[] {
        if (!text || typeof text !== "string") return []
        return text
            .toLowerCase()
            .replace(/['’`\-_]/g, " ")
            .replace(/[^\p{L}\p{N}\s]/gu, "")
            .split(/\s+/)
            .filter((w) => w.length > 1)
    }

    // Matches a standalone or short focused verse number when a passage is open (guarded from prose)
    private findNextVerseCue(cleanInput: string, currentlyOutputted?: string | null): MatchResult | null {
        const current = currentlyOutputted ? this.parseReference(currentlyOutputted) : null
        if (!current) return null

        const tail = cleanInput
            .trim()
            .slice(-48)
            .replace(/^[.,;!?"'()[\]\s]+|[.,;!?"'()[\]\s]+$/g, "")
        const tokenCount = tail.split(/\s+/).filter(Boolean).length
        if (tokenCount > 3) return null
        if (/\b(?:things?|points?|years?|days?|weeks?|months?|hours?|minutes?|seconds?|times?|ways?|steps?|reasons?|people|persons?|men|women|percent|dollars?|cents?|naira|pounds?|euros?|am|pm|o'clock|old|grade|pages?|chapters?|verses?|hundred|thousand|million)\b/iu.test(tail)) {
            return null
        }

        const cueMatch = tail.match(/\b(\d+)\b(?!.*\b\d+\b)/)
        if (!cueMatch) return null
        const cue = Number(cueMatch[1])
        if (!Number.isFinite(cue) || cue === current.verse) return null

        const chapterData = this.cacheData.referenceIndex.get(`${current.book.toLowerCase()} ${current.chapter}`)
        if (!chapterData || cue < 1 || cue > chapterData.verseCount) return null

        const distance = Math.abs(cue - current.verse)
        return {
            type: "scripture",
            content: `${chapterData.bookName} ${chapterData.chapterNumber}:${cue}`,
            confidence: distance <= 2 ? 92 : 88
        }
    }

    /**
     * Checks whether recent spoken words align with a specific verse in the active chapter,
     * allowing prose-embedded bare numbers (e.g. "...in 19 where Jesus said...") to trigger safely.
     */
    public verifyVerseWordOverlap(bookName: string, chapter: number, verse: number, spokenText: string): boolean {
        const chapterData = this.cacheData.referenceIndex.get(`${bookName.toLowerCase()} ${chapter}`)
        if (!chapterData || verse < 1 || verse > chapterData.verseCount) return false

        const verseId = this.cacheData.verseToIdMap.get(`${chapterData.bookName.toLowerCase()} ${chapter}:${verse}`)
        if (verseId === undefined) return false

        const recentTokens = this.tokenizeText(spokenText).slice(-24)
        if (recentTokens.length < 3) return false
        const spokenWordIds = new Set<number>()
        for (const t of recentTokens) {
            const wid = this.cacheData.vocabToIdMap.get(t)
            if (wid !== undefined) spokenWordIds.add(wid)
        }
        if (spokenWordIds.size < 2) return false

        const start = this.cacheData.verseTokensOffsets[verseId]
        const end = this.cacheData.verseTokensOffsets[verseId + 1]
        const seen = new Set<number>()
        let matchedDistinctive = 0
        let totalDistinctive = 0

        for (let i = start; i < end; i++) {
            const wid = this.cacheData.verseTokens[i]
            if (seen.has(wid)) continue
            seen.add(wid)
            const idf = this.cacheData.wordIdf[wid] || 0
            if (idf < 2.0) continue
            totalDistinctive++
            if (spokenWordIds.has(wid)) matchedDistinctive++
        }

        const coverage = totalDistinctive > 0 ? matchedDistinctive / totalDistinctive : 0
        return matchedDistinctive >= 2 && (coverage >= 0.32 || matchedDistinctive >= 3)
    }

    // share of the verse's word weight that the spoken words account for
    private verseCoverage(verseId: number, queryWords: Set<number>): number {
        let total = 0
        let covered = 0
        for (let i = this.cacheData.verseTokensOffsets[verseId]; i < this.cacheData.verseTokensOffsets[verseId + 1]; i++) {
            const wordId = this.cacheData.verseTokens[i]
            const idf = this.cacheData.wordIdf[wordId]
            if (idf <= 0.3) continue
            total += idf
            if (queryWords.has(wordId)) covered += idf
        }
        return total ? covered / total : 0
    }

    // Calculates sequential phrase / n-gram match between input tokens and verse tokens
    private computePhraseMatch(verseId: number, queryWordIds: number[]): { bonus: number; maxRun: number; matchingBigrams: number } {
        if (queryWordIds.length < 2) return { bonus: 1.0, maxRun: queryWordIds.length, matchingBigrams: 0 }

        const start = this.cacheData.verseTokensOffsets[verseId]
        const end = this.cacheData.verseTokensOffsets[verseId + 1]
        const verseLen = end - start
        if (verseLen === 0) return { bonus: 1.0, maxRun: 0, matchingBigrams: 0 }

        const qLen = queryWordIds.length

        // Find the longest contiguous matching sub-sequence of query tokens within the verse
        let maxRun = 0
        for (let i = start; i < end; i++) {
            for (let j = 0; j < qLen; j++) {
                if (this.cacheData.verseTokens[i] === queryWordIds[j]) {
                    let run = 1
                    while (i + run < end && j + run < qLen && this.cacheData.verseTokens[i + run] === queryWordIds[j + run]) {
                        run++
                    }
                    if (run > maxRun) maxRun = run
                }
            }
        }

        // Count matching bigrams (adjacent word pairs)
        let matchingBigrams = 0
        const totalBigrams = qLen - 1
        for (let j = 0; j < totalBigrams; j++) {
            const w1 = queryWordIds[j]
            const w2 = queryWordIds[j + 1]
            for (let i = start; i < end - 1; i++) {
                if (this.cacheData.verseTokens[i] === w1 && this.cacheData.verseTokens[i + 1] === w2) {
                    matchingBigrams++
                    break
                }
            }
        }

        // Exact full phrase match
        if (maxRun === qLen) return { bonus: 1.6, maxRun, matchingBigrams }

        // Substantial contiguous phrase match (e.g. 3+ contiguous words matching)
        if (maxRun >= 3) {
            const runRatio = maxRun / qLen
            return { bonus: 1.2 + runRatio * 0.3, maxRun, matchingBigrams }
        }

        if (matchingBigrams > 0) {
            const bigramRatio = matchingBigrams / totalBigrams
            return { bonus: 1.0 + bigramRatio * 0.4, maxRun, matchingBigrams }
        }

        // For short queries (<= 5 tokens) where words are scattered with 0 adjacent bigrams, apply a penalty
        if (qLen >= 3 && qLen <= 5) return { bonus: 0.65, maxRun, matchingBigrams }

        return { bonus: 1.0, maxRun, matchingBigrams }
    }

    private parseReference(refStr: string): { book: string; chapter: number; verse: number } | null {
        if (!refStr) return null
        const match = refStr.match(/^((?:[1-3]\s+)?[\p{L}\s]+)\s+(\d+):(\d+)(?:-(\d+))?$/u)
        if (!match) return null
        return {
            book: match[1].trim(),
            chapter: parseInt(match[2], 10),
            verse: match[4] ? parseInt(match[4], 10) : parseInt(match[3], 10)
        }
    }

    private getUpcomingVerseMap(currentRefStr: string, maxLookahead: number = 3): Map<number, number> {
        const upcoming = new Map<number, number>()
        const parsed = this.parseReference(currentRefStr)
        if (!parsed) return upcoming

        let currentBook = parsed.book
        let currentChap = parsed.chapter
        let currentVerse = parsed.verse

        for (let dist = 1; dist <= maxLookahead; dist++) {
            const nextVerseNum = currentVerse + 1
            const refKey = `${currentBook.toLowerCase()} ${currentChap}`
            const chapterData = this.cacheData.referenceIndex.get(refKey)

            if (chapterData && nextVerseNum <= chapterData.verseCount) {
                const verseId = chapterData.startVerseId + (nextVerseNum - 1)
                upcoming.set(verseId, dist)
                currentVerse = nextVerseNum
            } else {
                const nextChapKey = `${currentBook.toLowerCase()} ${currentChap + 1}`
                const nextChapData = this.cacheData.referenceIndex.get(nextChapKey)
                if (nextChapData && nextChapData.verseCount >= 1) {
                    const verseId = nextChapData.startVerseId
                    upcoming.set(verseId, dist)
                    currentChap++
                    currentVerse = 1
                } else {
                    break
                }
            }
        }

        return upcoming
    }

    public async findContentMatch(cleanInput: string, currentlyOutputted?: string | null, isCancelled?: () => boolean): Promise<MatchResult | null> {
        const parsedCurrent = this.parseReference(currentlyOutputted || "")
        const upcomingVerseMap = this.getUpcomingVerseMap(currentlyOutputted || "", 3)

        const allTokens = this.tokenizeText(cleanInput)
        if (allTokens.length < 4) return null

        const windowSizes = [24, 68]
        let bestResult: { match: MatchResult | null; hasAnyCandidates: boolean; isAmbiguous: boolean } | null = null

        for (let i = 0; i < windowSizes.length; i++) {
            if (isCancelled?.()) return null

            if (i > 0) {
                await new Promise((resolve) => setTimeout(resolve, 0))
                if (isCancelled?.()) return null
            }

            const size = windowSizes[i]
            const evalResult = this.evaluateContentMatch(allTokens, size, parsedCurrent, upcomingVerseMap, currentlyOutputted)

            if (!evalResult.hasAnyCandidates) break

            if (evalResult.match) {
                if (evalResult.match.confidence >= 80 && !evalResult.isAmbiguous) {
                    return evalResult.match
                }
                if (!bestResult || !bestResult.match || evalResult.match.confidence > bestResult.match.confidence) {
                    bestResult = evalResult
                }
            } else if (!bestResult) {
                bestResult = evalResult
            }
        }

        return bestResult?.match || null
    }

    private evaluateContentMatch(allTokens: string[], windowSize: number, parsedCurrent: { book: string; chapter: number; verse: number } | null, upcomingVerseMap: Map<number, number>, currentlyOutputted?: string | null): { match: MatchResult | null; hasAnyCandidates: boolean; isAmbiguous: boolean } {
        const inputTokens = allTokens.slice(-windowSize)
        const tokenThreshold = 0.3

        // Resolve exact tokens + automatic whole-Bible phonetic/SymSpell expansion for OOV/split ASR tokens
        const resolvedTokens: Array<{ wordId: number; weight: number; isExact: boolean }> = []
        for (let index = 0; index < inputTokens.length; ) {
            const token = inputTokens[index]
            const nextToken = index + 1 < inputTokens.length ? inputTokens[index + 1] : null
            const exactId = this.cacheData.vocabToIdMap.get(token)

            if (nextToken) {
                const nextId = this.cacheData.vocabToIdMap.get(nextToken)
                const exactIdf = exactId !== undefined ? this.cacheData.wordIdf[exactId] : 0
                const nextIdf = nextId !== undefined ? this.cacheData.wordIdf[nextId] : 0
                // Check 2-token accidental split joins (e.g. "weak get" -> "wicked", "for ever" -> "forever")
                if (exactId === undefined || nextId === undefined || exactIdf < 6.8 || nextIdf < 6.8) {
                    const splitHit = lookupFuzzyVocabMatch(token, nextToken, this.cacheData, true)
                    if (splitHit?.consumedTwo) {
                        resolvedTokens.push({ wordId: splitHit.wordId, weight: splitHit.weight, isExact: false })
                        index += 2
                        continue
                    }
                }
            }

            if (exactId !== undefined) {
                resolvedTokens.push({ wordId: exactId, weight: 1.0, isExact: true })
                index += 1
                continue
            }

            const fuzzyHit = lookupFuzzyVocabMatch(token, null, this.cacheData, false)
            resolvedTokens.push(fuzzyHit ? { wordId: fuzzyHit.wordId, weight: fuzzyHit.weight, isExact: false } : { wordId: -1, weight: 0, isExact: false })
            index += 1
        }

        const totalTokensCount = resolvedTokens.length
        const highValueTokensWithWeight: Array<{ wordId: number; weightedIdf: number; isExact: boolean }> = []

        for (let index = 0; index < totalTokensCount; index++) {
            const resolved = resolvedTokens[index]
            if (resolved.wordId < 0) continue

            const idf = this.cacheData.wordIdf[resolved.wordId]
            if (idf <= tokenThreshold) continue

            const distanceFromEnd = totalTokensCount - 1 - index
            const decayWeight = Math.pow(0.98, distanceFromEnd)
            highValueTokensWithWeight.push({ wordId: resolved.wordId, weightedIdf: idf * decayWeight * resolved.weight, isExact: resolved.isExact })
        }

        if (highValueTokensWithWeight.length < 2) {
            return { match: null, hasAnyCandidates: false, isAmbiguous: false }
        }

        const candidateScores = new Map<number, number>()
        const candidateMatchedIdfSum = new Map<number, number>()
        const candidateMatchedCount = new Map<number, number>()
        const candidateExactCount = new Map<number, number>()

        for (const item of highValueTokensWithWeight) {
            const startOffset = this.cacheData.wordPostingsOffsets[item.wordId]
            const endOffset = this.cacheData.wordPostingsOffsets[item.wordId + 1]

            for (let offset = startOffset; offset < endOffset; offset++) {
                const verseId = this.cacheData.wordPostings[offset]
                const prevScore = candidateScores.get(verseId) || 0
                const prevMatchedIdf = candidateMatchedIdfSum.get(verseId) || 0
                const prevCount = candidateMatchedCount.get(verseId) || 0

                candidateScores.set(verseId, prevScore + item.weightedIdf)
                candidateMatchedIdfSum.set(verseId, prevMatchedIdf + item.weightedIdf)
                candidateMatchedCount.set(verseId, prevCount + 1)
                if (item.isExact) candidateExactCount.set(verseId, (candidateExactCount.get(verseId) || 0) + 1)
            }
        }

        if (candidateScores.size === 0) {
            return { match: null, hasAnyCandidates: false, isAmbiguous: false }
        }

        const oovIdf = Math.min(5.0, Math.log(this.cacheData.totalVerses + 1) * 0.5)
        const recentHighValueIdfSum = resolvedTokens.reduce((sum, resolved, index) => {
            const idf = resolved.wordId < 0 ? oovIdf : this.cacheData.wordIdf[resolved.wordId]
            if (idf <= tokenThreshold) return sum
            const distanceFromEnd = totalTokensCount - 1 - index
            return sum + idf * Math.pow(0.98, distanceFromEnd)
        }, 0)

        const evaluatedCandidates: Array<{
            verseId: number
            ref: string
            finalScore: number
            matchedIdf: number
            isCurrent: boolean
            upcomingDistance: number | null
            maxRun: number
        }> = []

        const currentVerseId = currentlyOutputted ? this.cacheData.verseToIdMap.get(currentlyOutputted.toLowerCase()) : undefined
        const queryWords = new Set(highValueTokensWithWeight.map((item) => item.wordId))
        const queryWordIds = resolvedTokens.map((r) => r.wordId)

        for (const [verseId, accumulatedIdf] of candidateScores.entries()) {
            const matchCount = candidateMatchedCount.get(verseId) || 0
            const exactCount = candidateExactCount.get(verseId) || 0

            const isCurrent = currentVerseId === verseId
            const upcomingDist = upcomingVerseMap.get(verseId) ?? null

            let requiredMatches = 2
            if (isCurrent) requiredMatches = 2
            else if (upcomingDist !== null) requiredMatches = 3

            if (matchCount < requiredMatches) continue
            // Guard against spurious loose/fuzzy hits on everyday words in random sermon prose
            if (!isCurrent && upcomingDist !== 1) {
                if (exactCount === 0 && (matchCount < 3 || accumulatedIdf < 10.5)) continue
                if (matchCount === 2 && exactCount < 2 && accumulatedIdf < 11.5) continue
            } else if (exactCount === 0 && (matchCount < 3 || accumulatedIdf < 9.0)) {
                continue
            }

            const ref = this.cacheData.versePool[verseId]
            const matchedQueryIdf = candidateMatchedIdfSum.get(verseId) || 1.0
            let scoreRatio = recentHighValueIdfSum > 0 ? matchedQueryIdf / recentHighValueIdfSum : accumulatedIdf / matchedQueryIdf

            scoreRatio = Math.min(scoreRatio, 1.0)

            // Bonus for phrase / consecutive word matches vs scattered words
            const phraseMatch = this.computePhraseMatch(verseId, queryWordIds)
            scoreRatio *= phraseMatch.bonus

            // For short inputs (e.g. 4 tokens like "In the beginning God"), require consecutive phrase match (at least 3 contiguous tokens or exact match)
            if (allTokens.length <= 4 && phraseMatch.maxRun < 3 && !isCurrent) continue

            // Require sufficient information content (total matched IDF) so a few common words don't get inflated to high confidence
            const isExactPhrase = phraseMatch.maxRun === queryWordIds.length
            const minIdfForFullConfidence = isCurrent || upcomingDist === 1 ? 7 : isExactPhrase ? 7.5 : phraseMatch.maxRun >= 4 ? 9 : 13
            scoreRatio *= Math.min(1, accumulatedIdf / minIdfForFullConfidence)

            // a handful of common words can match a long verse completely; the match is worth what it covers of the verse
            const coverageTarget = Math.min(0.32, Math.max(0.16, queryWords.size * 0.04))
            scoreRatio *= Math.min(1, this.verseCoverage(verseId, queryWords) / coverageTarget)
            const candidateParsed = this.parseReference(ref)

            if (isCurrent) {
                scoreRatio *= 1.25
            } else if (upcomingDist === 1) {
                scoreRatio *= 1.15
            } else if (upcomingDist === 2) {
                scoreRatio *= 0.75
            } else if (upcomingDist === 3) {
                scoreRatio *= 0.5
            } else if (parsedCurrent && candidateParsed) {
                if (candidateParsed.book.toLowerCase() === parsedCurrent.book.toLowerCase() && candidateParsed.chapter === parsedCurrent.chapter) {
                    if (candidateParsed.verse < parsedCurrent.verse) {
                        scoreRatio *= 0.2
                    } else {
                        const verseDistance = candidateParsed.verse - parsedCurrent.verse
                        scoreRatio *= Math.pow(0.4, verseDistance - 1)
                    }
                } else {
                    scoreRatio *= 0.5
                }
            }

            const threshold = isCurrent || upcomingDist === 1 ? 0.18 : 0.34
            if (scoreRatio >= threshold) {
                evaluatedCandidates.push({
                    verseId,
                    ref,
                    finalScore: scoreRatio,
                    matchedIdf: accumulatedIdf,
                    isCurrent,
                    upcomingDistance: upcomingDist,
                    maxRun: phraseMatch.maxRun
                })
            }
        }

        if (evaluatedCandidates.length === 0) {
            return { match: null, hasAnyCandidates: true, isAmbiguous: false }
        }

        evaluatedCandidates.sort((a, b) => b.finalScore - a.finalScore)
        const topMatch = evaluatedCandidates[0]

        let isAmbiguous = false
        let ambiguityPenalty = 1.0
        let uniquenessMultiplier = 1.0

        if (evaluatedCandidates.length > 1) {
            const secondMatch = evaluatedCandidates[1]
            const relativeRatio = secondMatch.finalScore / (topMatch.finalScore || 1)

            if (relativeRatio > 0.75 && !topMatch.isCurrent && topMatch.upcomingDistance !== 1) {
                const topParsed = this.parseReference(topMatch.ref)
                const secondParsed = this.parseReference(secondMatch.ref)

                if (topParsed?.book.toLowerCase() !== secondParsed?.book.toLowerCase() || topParsed?.chapter !== secondParsed?.chapter) {
                    isAmbiguous = true
                    ambiguityPenalty = 1 - (relativeRatio - 0.75)
                }
            } else if (relativeRatio < 0.45) {
                // Dominant winner over the next candidate
                uniquenessMultiplier = 1.25
            } else if (relativeRatio < 0.6) {
                uniquenessMultiplier = 1.15
            }
        } else {
            // Only one candidate in the entire Bible matched
            uniquenessMultiplier = 1.4
        }

        let baseConfidence = topMatch.finalScore * 100 * ambiguityPenalty * uniquenessMultiplier

        // Only auto-promote unannounced quotes to >= 82% when backed by >= 4 consecutive words + high IDF OR strong 3-word distinctive phrase overlap;
        // loose common commentary ("things that are to be done", "mystery of the kingdom") stays queued <= 76% or filtered out so it never hijacks Auto-Present.
        if (
            !isAmbiguous &&
            ((topMatch.maxRun >= 5 && topMatch.matchedIdf >= 12.0) ||
                (topMatch.maxRun >= 4 && topMatch.matchedIdf >= 12.0) ||
                (topMatch.maxRun >= 3 && uniquenessMultiplier > 1.0 && topMatch.finalScore >= 0.56 && topMatch.matchedIdf >= 12.5))
        ) {
            baseConfidence = Math.max(baseConfidence, topMatch.maxRun >= 5 || topMatch.finalScore >= 0.68 ? 91 : 86)
        } else if (!isAmbiguous && topMatch.maxRun >= 3 && uniquenessMultiplier > 1.0 && topMatch.finalScore >= 0.45 && topMatch.matchedIdf >= 12.0) {
            baseConfidence = Math.max(baseConfidence, 82)
        } else if (topMatch.maxRun < 4 && !topMatch.isCurrent && topMatch.upcomingDistance !== 1) {
            if (topMatch.matchedIdf < 12.0 || topMatch.finalScore < 0.48) {
                return { match: null, hasAnyCandidates: true, isAmbiguous }
            }
            baseConfidence = Math.min(baseConfidence, 75)
        }

        const confidence = Math.min(Math.max(Math.round(baseConfidence), 51), 98)

        if (confidence < 70) {
            return { match: null, hasAnyCandidates: true, isAmbiguous }
        }

        return {
            match: { type: "scripture", content: topMatch.ref, confidence, scriptureMatchType: "content" },
            hasAnyCandidates: true,
            isAmbiguous
        }
    }

    private readonly DEBUG_MODE = false

    /**
     * Phase 1A Synchronous Fast-Path:
     * Executes explicit reference and anchored verse lookup with zero async yields or TF-IDF scans.
     */
    public searchSyncFast(transcript: string, currentlyOutputted?: string | null): MatchResult | null {
        const theological = correctTheologicalTerms(transcript)
        const refMishearings = normalizeMishearingsForReference(theological)

        const rawNormalizedNumbers = normalizeNumbers(transcript, this.cacheData.bookNames)
        const mishearingsNormalizedNumbers = normalizeNumbers(refMishearings, this.cacheData.bookNames)

        const rawNormalized = normalizeReferences(rawNormalizedNumbers, this.cacheData)
        const mishearingsNormalized = normalizeReferences(mishearingsNormalizedNumbers, this.cacheData)

        return (
            this.findReferenceMatch(mishearingsNormalized, transcript) ||
            this.findReferenceMatch(rawNormalized, transcript) ||
            this.findStandaloneVerseMatch(mishearingsNormalized, currentlyOutputted) ||
            this.findStandaloneVerseMatch(rawNormalized, currentlyOutputted)
        )
    }

    public async search(transcript: string, currentlyOutputted: string, isCancelled?: () => boolean, options?: { skipContent?: boolean }): Promise<MatchResult | null> {
        if (this.DEBUG_MODE) console.log("[DETECTION] Starting search with transcript:", transcript)
        if (isCancelled?.()) return null

        const refMatch = this.searchSyncFast(transcript, currentlyOutputted)
        if (this.DEBUG_MODE) console.log("[DETECTION] Reference match result:", refMatch)

        // Phase 1A Fast-Path Exit: return explicit references immediately BEFORE launching 4x TF-IDF content scans!
        if (refMatch && refMatch.confidence >= 75) return refMatch
        if (options?.skipContent) return refMatch || null

        if (isCancelled?.()) return null

        // Two-Stream Content Search: use prose-safe mishearings ("for" preserved!)
        const mishearingsCorrected = normalizeMishearings(correctTheologicalTerms(transcript))

        const prewarmedMatch = matchCommonBiblicalPhrase(mishearingsCorrected, this.cacheData) || matchCommonBiblicalPhrase(transcript, this.cacheData)
        if (prewarmedMatch) return prewarmedMatch

        const normalizedTail = normalizePhraseWindow(mishearingsCorrected).slice(-220)
        const cacheKey = `${normalizedTail}::${currentlyOutputted || ""}`
        if (normalizedTail && this.contentResultCache.has(cacheKey)) {
            return this.contentResultCache.get(cacheKey) || null
        }

        // 1. Run active-context and fresh-context evaluations simultaneously
        const activeRawPromise = this.findContentMatch(transcript, currentlyOutputted, isCancelled)
        const activeMishearingPromise = this.findContentMatch(mishearingsCorrected, currentlyOutputted, isCancelled)

        const freshRawPromise = currentlyOutputted ? this.findContentMatch(transcript, null, isCancelled) : Promise.resolve(null)
        const freshMishearingPromise = currentlyOutputted ? this.findContentMatch(mishearingsCorrected, null, isCancelled) : Promise.resolve(null)

        const [activeRaw, activeMishearing, freshRaw, freshMishearing] = await Promise.all([activeRawPromise, activeMishearingPromise, freshRawPromise, freshMishearingPromise])

        if (isCancelled?.()) return null

        const activeMatch = activeRaw && activeMishearing ? (activeRaw.confidence >= activeMishearing.confidence ? activeRaw : activeMishearing) : activeRaw || activeMishearing

        const freshMatch = freshRaw && freshMishearing ? (freshRaw.confidence >= freshMishearing.confidence ? freshRaw : freshMishearing) : freshRaw || freshMishearing

        let bestContentMatch: MatchResult | null = null

        // 2. Immediate Switch Logic: Prefer fresh context match if active context is absent or weak
        if (freshMatch && (!activeMatch || freshMatch.confidence > activeMatch.confidence + 5)) {
            bestContentMatch = freshMatch
        } else {
            bestContentMatch = activeMatch || freshMatch
        }

        if (normalizedTail) {
            if (this.contentResultCache.size >= MAX_CONTENT_CACHE_ENTRIES) {
                const oldest = this.contentResultCache.keys().next().value
                if (oldest !== undefined) this.contentResultCache.delete(oldest)
            }
            this.contentResultCache.set(cacheKey, bestContentMatch)
        }

        if (this.DEBUG_MODE) console.log("[DETECTION] Best content match:", bestContentMatch)

        return bestContentMatch || null
    }
}

function isFuzzyVerseTokenMatch(spokenWord: string, verseWord: string): boolean {
    if (spokenWord === verseWord) return true
    if (spokenWord.length < 5 || verseWord.length < 5) return false
    if (spokenWord.length >= 6 && verseWord.includes(spokenWord)) return true
    if (verseWord.length >= 6 && spokenWord.includes(verseWord)) return true
    const lenDiff = Math.abs(spokenWord.length - verseWord.length)
    if (lenDiff > 2) return false
    if (spokenWord[0] !== verseWord[0] && spokenWord[spokenWord.length - 1] !== verseWord[verseWord.length - 1]) return false

    const dp: number[] = Array.from({ length: verseWord.length + 1 }, (_, i) => i)
    for (let i = 1; i <= spokenWord.length; i++) {
        let prev = dp[0]
        dp[0] = i
        let rowMin = dp[0]
        for (let j = 1; j <= verseWord.length; j++) {
            const cost = spokenWord[i - 1] === verseWord[j - 1] ? 0 : 1
            const next = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost)
            prev = dp[j]
            dp[j] = next
            if (next < rowMin) rowMin = next
        }
        if (rowMin > 2) return false
    }
    return dp[verseWord.length] <= 2
}

/**
 * Predictive Reading-Follower against a loaded BibleCacheData instance.
 * Pure helper so tests and live UI share identical fuzzy/novel-token advancement logic.
 */
export function matchUpcomingVerseFromCache(
    cache: BibleCacheData,
    currentRef: string,
    spokenText: string,
    maxLookahead = 2
): { ref: string; confidence: number; matchedWords: number } | null {
    if (!cache || !currentRef || !spokenText) return null

    const parsed = currentRef.trim().match(/^(.+?)\s+(\d+):(\d+)/)
    if (!parsed) return null
    const bookKey = parsed[1].trim().toLowerCase()
    const chapter = parseInt(parsed[2], 10)
    const verse = parseInt(parsed[3], 10)
    const chapterInfo = cache.referenceIndex.get(`${bookKey} ${chapter}`)
    if (!chapterInfo) return null

    const recentWords = spokenText
        .toLowerCase()
        .replace(/['’`\-_]/g, " ")
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .split(/\s+/)
        .filter((w) => w.length > 1)
        .slice(-24)
    if (recentWords.length < 3) return null

    const spokenWordIds = new Set<number>()
    for (const w of recentWords) {
        const wid = cache.vocabToIdMap.get(w)
        if (wid !== undefined) spokenWordIds.add(wid)
    }
    const longSpokenWords = Array.from(new Set(recentWords.filter((w) => w.length >= 5)))
    if (spokenWordIds.size < 2 && longSpokenWords.length < 2) return null

    const currentVerseId = cache.verseToIdMap.get(`${chapterInfo.bookName} ${chapter}:${verse}`.toLowerCase())
    const currentVerseIds = new Set<number>()
    if (currentVerseId !== undefined) {
        const cStart = cache.verseTokensOffsets[currentVerseId]
        const cEnd = cache.verseTokensOffsets[currentVerseId + 1]
        for (let t = cStart; t < cEnd; t++) currentVerseIds.add(cache.verseTokens[t])
    }

    for (let step = 1; step <= maxLookahead; step++) {
        const targetVerseNum = verse + step
        if (targetVerseNum > chapterInfo.verseCount) break
        const targetRef = `${chapterInfo.bookName} ${chapter}:${targetVerseNum}`
        const verseId = cache.verseToIdMap.get(targetRef.toLowerCase())
        if (verseId === undefined) continue

        const tokStart = cache.verseTokensOffsets[verseId]
        const tokEnd = cache.verseTokensOffsets[verseId + 1]
        const verseLen = tokEnd - tokStart
        if (verseLen < 3) continue

        const seenVerseWords = new Set<number>()
        let matchedDistinctive = 0
        let novelDistinctive = 0
        let matchedIdf = 0
        for (let t = tokStart; t < tokEnd; t++) {
            const wid = cache.verseTokens[t]
            if (seenVerseWords.has(wid)) continue
            seenVerseWords.add(wid)
            const idf = cache.wordIdf[wid] || 1
            const isExact = spokenWordIds.has(wid)
            let isFuzzy = false
            if (!isExact && idf >= 2.2 && longSpokenWords.length > 0) {
                const verseWord = cache.vocabPool[wid] || ""
                if (verseWord.length >= 5) {
                    isFuzzy = longSpokenWords.some((sw) => isFuzzyVerseTokenMatch(sw, verseWord))
                }
            }
            if (isExact || isFuzzy) {
                matchedIdf += isExact ? idf : idf * 0.9
                if (idf >= 2.2) {
                    matchedDistinctive++
                    if (!currentVerseIds.has(wid)) novelDistinctive++
                }
            }
        }

        const coverage = matchedDistinctive / Math.max(1, seenVerseWords.size)
        const needed = step === 1 ? 3 : 4
        const fastStepOneMatch = step === 1 && novelDistinctive >= 2 && matchedIdf >= 4.2
        if (
            fastStepOneMatch ||
            (matchedDistinctive >= needed && matchedIdf >= 6.8) ||
            (step === 1 && matchedDistinctive >= 2 && coverage >= 0.42 && matchedIdf >= 5.5)
        ) {
            return {
                ref: targetRef,
                confidence: step === 1 ? 95 : 90,
                matchedWords: matchedDistinctive
            }
        }
    }

    return null
}

import { Bible } from "json-bible/lib/Bible"
import { get } from "svelte/store"
import { Main } from "../../../types/IPC/Main"
import { requestMain } from "../../IPC/main"
import { loadJsonBible } from "../../components/drawer/bible/scripture"
import { scriptures, smartModuleState } from "../../stores"
import { normalizeBookName } from "./referenceDictionary"
import { BibleSearchDetector, matchUpcomingVerseFromCache } from "./BibleSearchDetector"
import { CHAPTER_PATTERN, ORDINAL_PREFIX_PATTERN, VERSE_PATTERN } from "./referenceDictionary"
import { getOrBuildVocabFuzzyIndex } from "./biblePhoneticIndex"

const BOOK_ABBREV_MAP: Record<string, string> = {
    gen: "Genesis", ex: "Exodus", exod: "Exodus", lev: "Leviticus", num: "Numbers", deut: "Deuteronomy",
    josh: "Joshua", judg: "Judges", "1 sam": "1 Samuel", "2 sam": "2 Samuel", "1 kgs": "1 Kings", "2 kgs": "2 Kings",
    "1 chr": "1 Chronicles", "2 chr": "2 Chronicles", neh: "Nehemiah", esth: "Esther",
    ps: "Psalms", psa: "Psalms", psalm: "Psalms", prov: "Proverbs", pro: "Proverbs",
    eccl: "Ecclesiastes", ecc: "Ecclesiastes", song: "Song of Solomon", isa: "Isaiah", jer: "Jeremiah",
    lam: "Lamentations", ezek: "Ezekiel", dan: "Daniel", hos: "Hosea", obad: "Obadiah", mic: "Micah",
    nah: "Nahum", hab: "Habakkuk", zeph: "Zephaniah", hag: "Haggai", zech: "Zechariah", mal: "Malachi",
    matt: "Matthew", mat: "Matthew", mk: "Mark", lk: "Luke", jn: "John", rom: "Romans",
    "1 cor": "1 Corinthians", "2 cor": "2 Corinthians", gal: "Galatians", eph: "Ephesians",
    phil: "Philippians", php: "Philippians", col: "Colossians",
    "1 thess": "1 Thessalonians", "2 thess": "2 Thessalonians", "1 thes": "1 Thessalonians", "2 thes": "2 Thessalonians",
    "1 tim": "1 Timothy", "2 tim": "2 Timothy", tit: "Titus", phlm: "Philemon",
    heb: "Hebrews", jas: "James", "1 pet": "1 Peter", "2 pet": "2 Peter",
    "1 jn": "1 John", "2 jn": "2 John", "3 jn": "3 John", rev: "Revelation"
}

function resolveBookAlias(rawBook: string, availableBooks: string[]): string {
    const cleaned = normalizeBookName(rawBook.replace(/\.+/g, " ").replace(/\s+/g, " ").trim())
    const low = cleaned.toLowerCase()
    const mapped = BOOK_ABBREV_MAP[low] || cleaned
    const mappedLow = mapped.toLowerCase()
    const exact = availableBooks.find((b) => b.toLowerCase() === mappedLow || b.toLowerCase() === low)
    if (exact) return exact
    if (mappedLow === "psalms") {
        const singular = availableBooks.find((b) => b.toLowerCase() === "psalm")
        if (singular) return singular
    }
    return availableBooks.find((b) => b.toLowerCase().startsWith(low)) || mapped
}

export interface BibleCacheData {
    versePool: string[]
    verseTexts?: string[]
    verseToIdMap: Map<string, number>
    referenceIndex: Map<string, { bookName: string; chapterNumber: number; startVerseId: number; verseCount: number }>
    vocabPool: string[]
    vocabToIdMap: Map<string, number>
    wordIdf: Float32Array
    wordPostingsOffsets: Uint32Array
    wordPostings: Uint32Array
    verseTokensOffsets: Uint32Array
    verseTokens: Uint32Array
    bookNames: string[]
    refRegex: RegExp | null
    totalVerses: number
}

export class BibleCacheManager {
    private static readonly MAX_CACHED_BIBLES = 1
    private static caches: Map<string, BibleSearchDetector> = new Map()
    private static rawCaches: Map<string, BibleCacheData> = new Map()
    private static cachePromises: Map<string, Promise<BibleSearchDetector | null>> = new Map()
    private static ftsIndexedIds: Set<string> = new Set()

    private static evictOldestIfNeeded(keepId: string) {
        while (this.caches.size >= this.MAX_CACHED_BIBLES) {
            const oldestKey = Array.from(this.caches.keys()).find((k) => k !== keepId)
            if (!oldestKey) break
            this.caches.delete(oldestKey)
            this.rawCaches.delete(oldestKey)
            this.cachePromises.delete(oldestKey)
        }
    }

    private static syncFtsIndexInBackground(bibleId: string, bible: Bible) {
        if (this.ftsIndexedIds.has(bibleId) || typeof window === "undefined") return
        // When the native Rust FreeShow Smart module is installed, Rust indexes the .fsb Bible directly on disk
        // (avoids cloning 31,102 verse objects over Electron IPC into Node.js SQLite and spiking RAM!)
        if (get(smartModuleState)?.installed) {
            this.ftsIndexedIds.add(bibleId)
            return
        }
        this.ftsIndexedIds.add(bibleId)
        try {
            const verses: Array<{ bookNum: number; bookName: string; chapter: number; verse: number; text: string }> = []
            bible.books.forEach((book, idx) => {
                for (const chapter of book.chapters) {
                    for (const verse of chapter.verses) {
                        verses.push({
                            bookNum: idx + 1,
                            bookName: book.name,
                            chapter: chapter.number,
                            verse: verse.number,
                            text: (verse.text || "").trim()
                        })
                    }
                }
            })
            if (verses.length > 0) {
                void requestMain(Main.AI_BIBLE_INDEX, { bibleId, verses }, undefined, 15000).catch(() => {})
            }
        } catch {}
    }

    public static getLoadedDetector(bibleId: string): BibleSearchDetector | null {
        return this.caches.get(bibleId) || null
    }

    public static getRawCache(bibleId: string): BibleCacheData | null {
        return this.rawCaches.get(bibleId) || null
    }

    /**
     * Resolves an offline verse or verse-range reference ("Psalm 34:1", "Ps. 103:1-5", "Col. 1:9")
     * from cached loaded Bible data. Returns null if the Bible is not cached yet.
     */
    public static getVerseText(bibleId: string, rawRef: string): string | null {
        const cache = this.rawCaches.get(bibleId)
        if (!cache || !rawRef) return null

        const match = rawRef
            .trim()
            .match(/^([1-3]?\s*[A-Za-z][A-Za-z.\s]{1,22}?)\s+(\d{1,3})\s*[:.]\s*(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?$/)
        if (!match) return null

        const book = resolveBookAlias(match[1], cache.bookNames)
        const chapter = Number(match[2])
        const vStart = Number(match[3])
        const vEnd = match[4] ? Math.min(Number(match[4]), vStart + 7) : vStart
        if (!book || chapter < 1 || vStart < 1) return null

        const lines: string[] = []
        for (let v = vStart; v <= vEnd; v++) {
            const vid = cache.verseToIdMap.get(`${book.toLowerCase()} ${chapter}:${v}`)
            if (vid === undefined) continue
            const text = (cache.verseTexts?.[vid] || "").trim()
            if (!text) continue
            lines.push(vEnd > vStart ? `${v} ${text}` : text)
        }
        return lines.length ? lines.join(" ") : null
    }

    public static async getVerseTextAsync(bibleId: string, rawRef: string): Promise<string | null> {
        if (!bibleId || !rawRef) return null
        if (!this.rawCaches.has(bibleId)) {
            await this.getCache(bibleId)
        }
        return this.getVerseText(bibleId, rawRef)
    }

    public static async getCache(bibleId: string): Promise<BibleSearchDetector | null> {
        if (this.caches.has(bibleId)) return this.caches.get(bibleId)!
        if (this.cachePromises.has(bibleId)) return await this.cachePromises.get(bibleId)!

        const promise = (async () => {
            const scriptureData = get(scriptures)[bibleId]
            if (!scriptureData || scriptureData?.api) return null

            const bible = (await loadJsonBible(bibleId))?.data
            if (!bible) return null

            const cacheData = await this.buildCacheAsync(bible)
            const searchCache = new BibleSearchDetector(cacheData)

            this.evictOldestIfNeeded(bibleId)
            this.rawCaches.set(bibleId, cacheData)
            this.caches.set(bibleId, searchCache)
            this.syncFtsIndexInBackground(bibleId, bible)
            return searchCache
        })()

        this.cachePromises.set(bibleId, promise)
        const result = await promise
        if (!result) this.cachePromises.delete(bibleId)
        return result
    }

    /**
     * Preloads all local Bibles sequentially in the background without blocking frames.
     */
    public static preloadAllInBackground(bibleIds: string[]) {
        let index = 0
        const loadNext = () => {
            if (index >= bibleIds.length) return
            const id = bibleIds[index++]
            if (!this.caches.has(id) && !this.cachePromises.has(id)) {
                this.getCache(id).then(() => {
                    if ("requestIdleCallback" in window) {
                        window.requestIdleCallback(loadNext)
                    } else {
                        setTimeout(loadNext, 50)
                    }
                })
            } else {
                loadNext()
            }
        }

        if ("requestIdleCallback" in window) {
            window.requestIdleCallback(loadNext)
        } else {
            setTimeout(loadNext, 100)
        }
    }

    /**
     * Instant lookup: Converts a canonical reference or verse ID from one translation directly into another.
     */
    public static getReferenceInTranslation(targetBibleId: string, verseRef: string): string | null {
        const cache = this.rawCaches.get(targetBibleId)
        if (!cache) return null

        const verseId = cache.verseToIdMap.get(verseRef.toLowerCase())
        if (verseId !== undefined && cache.versePool[verseId]) {
            return cache.versePool[verseId]
        }
        return null
    }

    /**
     * Checks whether a book+chapter is warm in the active Bible cache (used on speculative interim partials).
     */
    public static prewarmBookChapter(bibleId: string, bookName: string, chapterNumber: number): boolean {
        const cache = this.rawCaches.get(bibleId)
        if (!cache) return false
        return cache.referenceIndex.has(`${bookName.toLowerCase()} ${chapterNumber}`)
    }

    /**
     * Predictive Reading-Follower: checks whether recent spoken words align with the UPCOMING verse (v+1 or v+2)
     * so projection can smoothly anticipate and advance while the pastor reads aloud, even with minor ASR typos.
     */
    public static matchUpcomingVerseByWords(
        bibleId: string,
        currentRef: string,
        spokenText: string,
        maxLookahead = 2
    ): { ref: string; confidence: number; matchedWords: number } | null {
        const cache = this.rawCaches.get(bibleId)
        return cache ? matchUpcomingVerseFromCache(cache, currentRef, spokenText, maxLookahead) : null
    }

    private static tokenizeText(text: string): string[] {
        if (!text || typeof text !== "string") return []
        return text
            .toLowerCase()
            .replace(/['’`\-_]/g, " ")
            .replace(/[^\p{L}\p{N}\s]/gu, "")
            .split(/\s+/)
            .filter((w) => w.length > 1)
    }

    /**
     * Non-blocking cache construction using yield-to-main-thread scheduling.
     */
    private static async buildCacheAsync(bible: Bible): Promise<BibleCacheData> {
        const versePool: string[] = []
        const verseTexts: string[] = []
        const verseToIdMap: Map<string, number> = new Map()
        const referenceIndex: Map<string, { bookName: string; chapterNumber: number; startVerseId: number; verseCount: number }> = new Map()
        const vocabPool: string[] = []
        const vocabToIdMap: Map<string, number> = new Map()
        const bookNames: string[] = []
        let totalVerses = 0

        const tempPostingsMap: Map<number, number[]> = new Map()
        const tempVerseTokensMap: number[][] = []

        let lastYield = performance.now()
        const maybeYield = async () => {
            if (performance.now() - lastYield > 8) {
                // Yield frame if execution takes >8ms
                await new Promise((resolve) => setTimeout(resolve, 0))
                lastYield = performance.now()
            }
        }

        // Pass 1: Build verse pool and reference indices asynchronously
        for (const book of bible.books) {
            bookNames.push(book.name)
            for (const chapter of book.chapters) {
                const refKey = `${book.name.toLowerCase()} ${chapter.number}`
                const startVerseId = totalVerses
                let chapterVerseCount = 0

                for (const verse of chapter.verses) {
                    const verseRef = `${book.name} ${chapter.number}:${verse.number}`
                    const verseId = totalVerses

                    versePool.push(verseRef)
                    verseTexts.push((verse.text || "").trim())
                    verseToIdMap.set(verseRef.toLowerCase(), verseId)
                    totalVerses++
                    chapterVerseCount++

                    const rawTokens = this.tokenizeText(verse.text)
                    const verseTokenIds: number[] = []
                    const uniqueWordIds = new Set<number>()

                    for (const word of rawTokens) {
                        let wordId = vocabToIdMap.get(word)
                        if (wordId === undefined) {
                            wordId = vocabPool.length
                            vocabToIdMap.set(word, wordId)
                            vocabPool.push(word)
                        }
                        verseTokenIds.push(wordId)
                        uniqueWordIds.add(wordId)
                    }

                    tempVerseTokensMap.push(verseTokenIds)

                    for (const wordId of uniqueWordIds) {
                        let list = tempPostingsMap.get(wordId)
                        if (!list) {
                            list = []
                            tempPostingsMap.set(wordId, list)
                        }
                        list.push(verseId)
                    }
                }

                referenceIndex.set(refKey, {
                    bookName: book.name,
                    chapterNumber: chapter.number,
                    startVerseId,
                    verseCount: chapterVerseCount
                })
            }
            await maybeYield()
        }

        // Pass 2: Pack vocabulary IDFs & word postings into typed arrays
        const vocabSize = vocabPool.length
        const wordIdf = new Float32Array(vocabSize)
        const wordPostingsOffsets = new Uint32Array(vocabSize + 1)

        let totalPostingsCount = 0
        for (let wordId = 0; wordId < vocabSize; wordId++) {
            const list = tempPostingsMap.get(wordId) || []
            wordPostingsOffsets[wordId] = totalPostingsCount
            totalPostingsCount += list.length

            const docFreq = list.length
            wordIdf[wordId] = Math.log((totalVerses + 1) / (docFreq + 1))
        }
        wordPostingsOffsets[vocabSize] = totalPostingsCount

        const wordPostings = new Uint32Array(totalPostingsCount)
        for (let wordId = 0; wordId < vocabSize; wordId++) {
            const list = tempPostingsMap.get(wordId) || []
            const offset = wordPostingsOffsets[wordId]
            for (let i = 0; i < list.length; i++) {
                wordPostings[offset + i] = list[i]
            }
        }
        tempPostingsMap.clear()

        await maybeYield()

        // Pass 3: Pack verse tokens
        const verseTokensOffsets = new Uint32Array(totalVerses + 1)
        let totalVerseTokensCount = 0

        for (let verseId = 0; verseId < totalVerses; verseId++) {
            const tokens = tempVerseTokensMap[verseId] || []
            verseTokensOffsets[verseId] = totalVerseTokensCount
            totalVerseTokensCount += tokens.length
        }
        verseTokensOffsets[totalVerses] = totalVerseTokensCount

        const verseTokens = new Uint32Array(totalVerseTokensCount)
        for (let verseId = 0; verseId < totalVerses; verseId++) {
            const tokens = tempVerseTokensMap[verseId] || []
            const offset = verseTokensOffsets[verseId]
            for (let i = 0; i < tokens.length; i++) {
                verseTokens[offset + i] = tokens[i]
            }
        }
        tempVerseTokensMap.length = 0

        const bookPattern = bookNames.map((b) => b.replace(/\s+/g, "\\s+")).join("|")
        const refRegex = new RegExp(`\\b((?:(?:[1-3]|${ORDINAL_PREFIX_PATTERN})\\s+)?(?:${bookPattern}))\\b\\s*(?:${CHAPTER_PATTERN})?\\s*(\\d+)(?:[\\s,:.]+(?:${VERSE_PATTERN})?\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?)?`, "iu")

        const cacheData: BibleCacheData = {
            versePool,
            verseTexts,
            verseToIdMap,
            referenceIndex,
            vocabPool,
            vocabToIdMap,
            wordIdf,
            wordPostingsOffsets,
            wordPostings,
            verseTokensOffsets,
            verseTokens,
            bookNames,
            refRegex,
            totalVerses
        }
        // Build VocabFuzzyIndex lazily on first fuzzy quote lookup (avoids hundreds of MB of eager startup heap bloat)
        return cacheData
    }
}

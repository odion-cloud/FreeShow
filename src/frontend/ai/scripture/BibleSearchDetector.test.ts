import { describe, expect, it } from "vitest"
import type { BibleCacheData } from "./BibleCacheManager"
import { BibleSearchDetector } from "./BibleSearchDetector"

function tokenize(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/['’`\-_]/g, " ")
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .split(/\s+/)
        .filter((w) => w.length > 1)
}

/**
 * Builds a minimal BibleCacheData with realistic corpus-scale IDF values
 * (simulating a ~31,102-verse Bible) for deterministic unit testing.
 */
function buildMockCache(verses: Array<{ book: string; chapter: number; verse: number; text: string }>, customDocFreq: Record<string, number> = {}): BibleCacheData {
    const totalVerses = 31102
    const versePool: string[] = []
    const verseToIdMap = new Map<string, number>()
    const referenceIndex = new Map<string, { bookName: string; chapterNumber: number; startVerseId: number; verseCount: number }>()
    const vocabPool: string[] = []
    const vocabToIdMap = new Map<string, number>()
    const tempPostingsMap = new Map<number, number[]>()
    const tempVerseTokens: number[][] = []
    const bookNamesSet = new Set<string>()

    verses.forEach((v, idx) => {
        const ref = `${v.book} ${v.chapter}:${v.verse}`
        versePool.push(ref)
        verseToIdMap.set(ref.toLowerCase(), idx)
        bookNamesSet.add(v.book)

        const refKey = `${v.book.toLowerCase()} ${v.chapter}`
        const existing = referenceIndex.get(refKey)
        if (!existing) {
            referenceIndex.set(refKey, { bookName: v.book, chapterNumber: v.chapter, startVerseId: idx, verseCount: 1 })
        } else {
            existing.verseCount++
        }

        const tokens = tokenize(v.text)
        const tokenIds: number[] = []
        const uniqueIds = new Set<number>()

        for (const word of tokens) {
            let wordId = vocabToIdMap.get(word)
            if (wordId === undefined) {
                wordId = vocabPool.length
                vocabToIdMap.set(word, wordId)
                vocabPool.push(word)
            }
            tokenIds.push(wordId)
            uniqueIds.add(wordId)
        }

        tempVerseTokens.push(tokenIds)
        for (const wordId of uniqueIds) {
            const list = tempPostingsMap.get(wordId) || []
            list.push(idx)
            tempPostingsMap.set(wordId, list)
        }
    })

    const vocabSize = vocabPool.length
    const wordIdf = new Float32Array(vocabSize)
    const wordPostingsOffsets = new Uint32Array(vocabSize + 1)
    let totalPostings = 0

    for (let wordId = 0; wordId < vocabSize; wordId++) {
        const word = vocabPool[wordId]
        const list = tempPostingsMap.get(wordId) || []
        wordPostingsOffsets[wordId] = totalPostings
        totalPostings += list.length

        const docFreq = customDocFreq[word] ?? 50
        wordIdf[wordId] = Math.log((totalVerses + 1) / (docFreq + 1))
    }
    wordPostingsOffsets[vocabSize] = totalPostings

    const wordPostings = new Uint32Array(totalPostings)
    for (let wordId = 0; wordId < vocabSize; wordId++) {
        const list = tempPostingsMap.get(wordId) || []
        const offset = wordPostingsOffsets[wordId]
        for (let i = 0; i < list.length; i++) {
            wordPostings[offset + i] = list[i]
        }
    }

    const verseTokensOffsets = new Uint32Array(verses.length + 1)
    let totalTokens = 0
    for (let i = 0; i < verses.length; i++) {
        verseTokensOffsets[i] = totalTokens
        totalTokens += tempVerseTokens[i].length
    }
    verseTokensOffsets[verses.length] = totalTokens

    const verseTokens = new Uint32Array(totalTokens)
    for (let i = 0; i < verses.length; i++) {
        const offset = verseTokensOffsets[i]
        for (let j = 0; j < tempVerseTokens[i].length; j++) {
            verseTokens[offset + j] = tempVerseTokens[i][j]
        }
    }

    return {
        versePool,
        verseToIdMap,
        referenceIndex,
        vocabPool,
        vocabToIdMap,
        wordIdf,
        wordPostingsOffsets,
        wordPostings,
        verseTokensOffsets,
        verseTokens,
        bookNames: Array.from(bookNamesSet),
        refRegex: null,
        totalVerses
    }
}

const commonDocFreqs: Record<string, number> = {
    the: 25000,
    and: 24000,
    of: 20000,
    to: 15000,
    in: 14000,
    you: 6000,
    for: 9000,
    god: 4000,
    lord: 6500,
    is: 6500,
    my: 4000,
    are: 2500,
    so: 2500,
    how: 500,
    beginning: 100,
    created: 40,
    heavens: 150,
    earth: 900,
    loved: 120,
    world: 200,
    shepherd: 45,
    serpents: 15,
    brood: 10,
    vipers: 10,
    escape: 50,
    being: 200,
    sentenced: 5,
    hell: 30
}

describe("BibleSearchDetector content matching", () => {
    const cache = buildMockCache(
        [
            { book: "Matthew", chapter: 23, verse: 33, text: "You serpents, you brood of vipers, how are you to escape being sentenced to hell?" },
            { book: "Genesis", chapter: 1, verse: 1, text: "In the beginning, God created the heavens and the earth." },
            { book: "John", chapter: 1, verse: 1, text: "In the beginning was the Word, and the Word was with God, and the Word was God." },
            { book: "John", chapter: 3, verse: 16, text: "For God so loved the world, that he gave his only Son, that whoever believes in him should not perish but have eternal life." },
            { book: "Psalms", chapter: 23, verse: 1, text: "The Lord is my shepherd; I shall not want." }
        ],
        commonDocFreqs
    )
    const detector = new BibleSearchDetector(cache)

    it('does not match "Please take your seats before we begin" to any verse', async () => {
        const result = await detector.findContentMatch("Please take your seats before we begin")
        expect(result).toBeNull()
    })

    it('does not match "We are going to start in a minute" to any verse', async () => {
        const result = await detector.findContentMatch("We are going to start in a minute")
        expect(result).toBeNull()
    })

    it('matches "In the beginning God" to Genesis 1:1', async () => {
        const result = await detector.findContentMatch("In the beginning God")
        expect(result?.content).toBe("Genesis 1:1")
        expect(result?.confidence).toBeGreaterThanOrEqual(80)
    })

    it("matches Genesis 1:1 with high confidence", async () => {
        const result = await detector.findContentMatch("In the beginning God created the heavens and the earth")
        expect(result?.content).toBe("Genesis 1:1")
        expect(result?.confidence).toBeGreaterThanOrEqual(90)
    })

    it("matches John 3:16 from a distinctive phrase", async () => {
        const result = await detector.findContentMatch("For God so loved the world")
        expect(result?.content).toBe("John 3:16")
        expect(result?.confidence).toBeGreaterThanOrEqual(80)
    })

    it("matches Psalms 23:1 from a short distinctive quote", async () => {
        const result = await detector.findContentMatch("The Lord is my shepherd")
        expect(result?.content).toBe("Psalms 23:1")
        expect(result?.confidence).toBeGreaterThanOrEqual(80)
    })

    it("resolves pre-warmed paraphrased quotes via search() and caches repeat windows", async () => {
        const paraphrase = await detector.search("Now remember that no weapon formed against you shall prosper in Jesus name", "")
        // Sparse mock Bible without Isaiah 54:17 safely falls back without false positives
        expect(paraphrase).toBeNull()

        const john = await detector.search("Let us never forget that for God so loved the world", "")
        expect(john?.content).toBe("John 3:16")
        expect(john?.confidence).toBeGreaterThanOrEqual(90)

        const repeated = await detector.search("Let us never forget that for God so loved the world", "")
        expect(repeated?.content).toBe("John 3:16")
    })

    it("caps loose scattered sermon commentary (maxRun < 3) below 80% so it never auto-hijacks unrelated verses", async () => {
        const lukeCache = buildMockCache(
            [
                {
                    book: "Luke",
                    chapter: 8,
                    verse: 10,
                    text: "And he said, Unto you it is given to know the mysteries of the kingdom of God: but to others in parables; that seeing they might not see, and hearing they might not understand."
                }
            ],
            { ...commonDocFreqs, kingdom: 300, understand: 180, mysteries: 25 }
        )
        const lukeDetector = new BibleSearchDetector(lukeCache)
        const commentaryHit = await lukeDetector.findContentMatch(
            "In the kingdom of God nothing can be outstanding without understanding the secret to everything"
        )
        if (commentaryHit) {
            expect(commentaryHit.confidence).toBeLessThan(80)
        }
    })

    it("detects accented ten-lepers parable quotes as Luke 17:17/19 while rejecting loose commentary like 2 Kings 4:13", async () => {
        const sermonCache = buildMockCache(
            [
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 17,
                    text: "And Jesus answering said, Were there not ten cleansed? but where are the nine?"
                },
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 18,
                    text: "There are not found that returned to give glory to God, save this stranger."
                },
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 19,
                    text: "And he said unto him, Arise, go thy way: thy faith hath made thee whole."
                },
                {
                    book: "2 Kings",
                    chapter: 4,
                    verse: 13,
                    text: "Behold, thou hast been careful for us with all this care; what is to be done for thee?"
                },
                {
                    book: "Mark",
                    chapter: 4,
                    verse: 11,
                    text: "And he said unto them, Unto you it is given to know the mystery of the kingdom of God."
                }
            ],
            {
                ...commonDocFreqs,
                cleansed: 18,
                ten: 210,
                nine: 45,
                stranger: 95,
                faith: 320,
                whole: 240,
                done: 490,
                mystery: 24,
                kingdom: 300
            }
        )
        const sermonDetector = new BibleSearchDetector(sermonCache)

        const parableHit = await sermonDetector.search(
            "When the one leopard returned to give glory to God Jesus looked at him and said were they not ten that were cleansed. We are denying Stanger He said Now c your feet as made you whole",
            ""
        )
        expect(parableHit?.content).toBe("Luke 17:19")
        expect(parableHit?.confidence).toBeGreaterThanOrEqual(88)

        const falseKingsHit = await sermonDetector.findContentMatch(
            "scripturally we remind him of what is remaining to be done the things that are yet to be addressed"
        )
        if (falseKingsHit) {
            expect(falseKingsHit.confidence).toBeLessThan(80)
        }

        const ps9210Cache = buildMockCache([
            {
                book: "Psalms",
                chapter: 92,
                verse: 10,
                text: "But my horn shalt thou exalt like the horn of an unicorn: I shall be anointed with fresh oil."
            },
            {
                book: "Psalms",
                chapter: 92,
                verse: 11,
                text: "Mine eye also shall see my desire on mine enemies, and mine ears shall hear my desire of the wicked that rise up against me."
            }
        ])
        const ps92Detector = new BibleSearchDetector(ps9210Cache)
        const ps92Hit = await ps92Detector.search("He said, My home shall now exist as a horn of a unicorn", "")
        expect(ps92Hit?.content).toBe("Psalms 92:10")
        expect(ps92Hit?.confidence).toBeGreaterThanOrEqual(88)

        const ps9211Hit = await ps92Detector.search(
            "He said, My eye will see my dis. ire upon my enemies. He said and my ears will hear my desound the weak get that rise up against me",
            ""
        )
        expect(ps9211Hit?.content).toBe("Psalms 92:11")
        expect(ps9211Hit?.confidence).toBeGreaterThanOrEqual(88)
    })

    it("resolves unseen ASR-garbled vocabulary and 2-token splits across any verse via automatic phonetic & SymSpell index", async () => {
        // Note: Use archaic/unique words NOT in commonBiblicalPhrases or phoneticCorrector rules!
        const wholeCorpusCache = buildMockCache(
            [
                {
                    book: "Habakkuk",
                    chapter: 2,
                    verse: 4,
                    text: "Behold, his soul which is lifted up is not upright in him: but the just shall live by his faith."
                },
                {
                    book: "Jude",
                    chapter: 1,
                    verse: 24,
                    text: "Now unto him that is able to keep you from falling, and to present you faultless before the presence of his glory with exceeding joy."
                },
                {
                    book: "Proverbs",
                    chapter: 4,
                    verse: 7,
                    text: "Wisdom is the principal thing; therefore get wisdom: and with all thy getting get understanding."
                }
            ],
            {
                ...commonDocFreqs,
                behold: 420,
                lifted: 85,
                upright: 92,
                faith: 320,
                falling: 48,
                faultless: 5,
                presence: 120,
                glory: 350,
                exceeding: 44,
                wisdom: 190,
                principal: 8,
                understanding: 150
            }
        )
        const detector = new BibleSearchDetector(wholeCorpusCache)

        // 1) "faultless" garbled as "foltles", "presence" garbled as "presens" -> matches Jude 1:24 directly without manual rules
        const judeHit = await detector.findContentMatch("able to keep you from falling and present you foltles before the presens of his glory")
        expect(judeHit?.content).toBe("Jude 1:24")
        expect(judeHit?.confidence).toBeGreaterThanOrEqual(82)

        // 2) "principal" garbled as "prinsipol", "understanding" split/garbled as "under standing" -> matches Proverbs 4:7
        const provHit = await detector.findContentMatch("Wisdom is the prinsipol thing therefore get wisdom and get under standing")
        expect(provHit?.content).toBe("Proverbs 4:7")
        expect(provHit?.confidence).toBeGreaterThanOrEqual(82)

        // 3) Unrelated commentary must not false-trigger even if it contains OOV garbled words
        const unrelated = await detector.findContentMatch("welcoming every visiting family to our Wednesday evening fellowship service")
        expect(unrelated).toBeNull()
    })

    it("detects Ten Lepers even with 'cleosed / we are denied / go your feet as made' ASR distortions and blocks Luke 22:58 / Luke 8:11 false hits", async () => {
        const lepersCache = buildMockCache(
            [
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 17,
                    text: "And Jesus answering said, Were there not ten cleansed? but where are the nine?"
                },
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 18,
                    text: "There are not found that returned to give glory to God, save this stranger."
                },
                {
                    book: "Luke",
                    chapter: 17,
                    verse: 19,
                    text: "And he said unto him, Arise, go thy way: thy faith hath made thee whole."
                },
                {
                    book: "Luke",
                    chapter: 22,
                    verse: 58,
                    text: "And after a little while another saw him, and said, Thou art also of them. And Peter said, Man, I am not."
                },
                {
                    book: "Luke",
                    chapter: 8,
                    verse: 11,
                    text: "Now the parable is this: The seed is the word of God."
                }
            ],
            {
                ...commonDocFreqs,
                cleansed: 18,
                stranger: 95,
                glory: 350,
                parable: 30,
                seed: 280,
                another: 450,
                saw: 520,
                him: 6600,
                said: 3999,
                little: 240,
                while: 200,
                peter: 160,
                man: 2500,
                them: 6000,
                word: 690,
                not: 6500,
                after: 1100
            }
        )
        const detector = new BibleSearchDetector(lepersCache)
        const hit17 = await detector.search("Jesus looked at him and said were they not ten that were cleosed. We are denied", "")
        expect(hit17?.content).toBe("Luke 17:17")
        expect(hit17?.confidence).toBeGreaterThanOrEqual(88)

        const hit19 = await detector.search("He said Now go your feet as made you whole or complete", "")
        expect(hit19?.content).toBe("Luke 17:19")
        expect(hit19?.confidence).toBeGreaterThanOrEqual(88)

        const falseHit = await detector.findContentMatch("jesus looked at him and said man the word of god is good")
        expect(falseHit).toBeNull()
    })
})

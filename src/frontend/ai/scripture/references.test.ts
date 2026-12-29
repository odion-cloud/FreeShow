import { describe, expect, it } from "vitest"
import type { BibleCacheData } from "./BibleCacheManager"
import { BibleSearchDetector } from "./BibleSearchDetector"
import { normalizeMishearingsForReference } from "./mishearings"
import { normalizeNumbers } from "./numbers"
import { correctTheologicalTerms, parseEnglishBcvReferences } from "./phoneticCorrector"
import { normalizeReferences } from "./references"

const mockCacheData: BibleCacheData = {
    versePool: [],
    verseToIdMap: new Map(),
    referenceIndex: new Map([
        ["jean 3", { bookName: "Jean", chapterNumber: 3, startVerseId: 0, verseCount: 36 }],
        ["jean 4", { bookName: "Jean", chapterNumber: 4, startVerseId: 36, verseCount: 54 }],
        ["romains 8", { bookName: "Romains", chapterNumber: 8, startVerseId: 90, verseCount: 39 }],
        ["juan 3", { bookName: "Juan", chapterNumber: 3, startVerseId: 129, verseCount: 36 }],
        ["johannes 3", { bookName: "Johannes", chapterNumber: 3, startVerseId: 165, verseCount: 36 }],
        ["john 3", { bookName: "John", chapterNumber: 3, startVerseId: 201, verseCount: 36 }],
        ["1 jean 1", { bookName: "1 Jean", chapterNumber: 1, startVerseId: 237, verseCount: 10 }],
        ["1 johannes 1", { bookName: "1 Johannes", chapterNumber: 1, startVerseId: 247, verseCount: 10 }]
    ]),
    vocabPool: [],
    vocabToIdMap: new Map(),
    wordIdf: new Float32Array(),
    wordPostingsOffsets: new Uint32Array(),
    wordPostings: new Uint32Array(),
    verseTokensOffsets: new Uint32Array(),
    verseTokens: new Uint32Array(),
    bookNames: ["Jean", "Romains", "Romans", "Revelation", "Juan", "Johannes", "John", "1 Jean", "1 Johannes"],
    refRegex: null,
    totalVerses: 300
}

describe("normalizeReferences - Multilingual", () => {
    it("normalizes spoken French references", () => {
        // "Jean chapitre trois verset seize"
        const numbersNormalized = normalizeNumbers("Jean chapitre trois verset seize")
        expect(numbersNormalized).toBe("jean chapitre 3 verset 16")
        expect(normalizeReferences(numbersNormalized, mockCacheData)).toBe("jean 3:16")

        // "Jean 3 verset 16"
        expect(normalizeReferences("Jean 3 verset 16", mockCacheData)).toBe("Jean 3:16")

        // "Jean 3 et 16"
        expect(normalizeReferences("Jean 3 et 16", mockCacheData)).toBe("Jean 3:16")

        // "verset 16 de Jean chapitre 3"
        expect(normalizeReferences("verset 16 de Jean chapitre 3", mockCacheData)).toBe("Jean 3:16")

        // "Jean 3 16"
        expect(normalizeReferences("Jean 3 16", mockCacheData)).toBe("Jean 3:16")

        // "le huitième chapitre de Romains"
        const numNormOrdinal = normalizeNumbers("le huitième chapitre de Romains")
        expect(normalizeReferences(numNormOrdinal, mockCacheData)).toBe("romains 8")

        // "1er Jean 1:4"
        expect(normalizeReferences("premier, Jean 1:4", mockCacheData)).toBe("1 Jean 1:4")
    })

    it("normalizes spoken Spanish references", () => {
        // "Juan capítulo 3 versículo 16"
        const numNorm = normalizeNumbers("Juan capítulo tres versículo dieciséis")
        expect(numNorm).toBe("juan capítulo 3 versículo 16")
        expect(normalizeReferences(numNorm, mockCacheData)).toBe("juan 3:16")

        // "versículo 16 de Juan capítulo 3"
        expect(normalizeReferences("versículo 16 de Juan capítulo 3", mockCacheData)).toBe("Juan 3:16")
    })

    it("normalizes spoken German references", () => {
        // "Johannes Kapitel 3 Vers 16"
        const numNorm = normalizeNumbers("Johannes Kapitel drei Vers sechzehn")
        expect(numNorm).toBe("johannes kapitel 3 vers 16")
        expect(normalizeReferences(numNorm, mockCacheData)).toBe("johannes 3:16")
    })

    it("normalizes spoken English references", () => {
        // "John chapter 3 verse 16"
        const numNorm = normalizeNumbers("John chapter three verse sixteen")
        expect(numNorm).toBe("john chapter 3 verse 16")
        expect(normalizeReferences(numNorm, mockCacheData)).toBe("john 3:16")

        expect(normalizeReferences(normalizeNumbers("let's go to Romans chapter eight verse one then", mockCacheData.bookNames), mockCacheData)).toBe("let's go to romans 8:1 then")
        expect(normalizeReferences(normalizeNumbers("look at Revelation chapter one verse seven"), mockCacheData)).toBe("look at revelation 1:7")
    })

    it("normalizes spoken Norwegian references", () => {
        // "Johannes kapittel tre vers seksten"
        const numNorm = normalizeNumbers("Johannes kapittel tre vers seksten")
        expect(numNorm).toBe("johannes kapittel 3 vers 16")
        expect(normalizeReferences(numNorm, mockCacheData)).toBe("johannes 3:16")

        // "vers 16 av Johannes kapittel 3"
        expect(normalizeReferences("vers 16 av Johannes kapittel 3", mockCacheData)).toBe("Johannes 3:16")

        // "Johannes 3 og 16"
        expect(normalizeReferences("Johannes 3 og 16", mockCacheData)).toBe("Johannes 3:16")

        // "Første Johannes 1:4"
        expect(normalizeReferences("Første Johannes 1:4", mockCacheData)).toBe("1 Johannes 1:4")
    })
})

const englishCacheData: BibleCacheData = {
    ...mockCacheData,
    referenceIndex: new Map([
        ["john 3", { bookName: "John", chapterNumber: 3, startVerseId: 0, verseCount: 36 }],
        ["song of solomon 2", { bookName: "Song of Solomon", chapterNumber: 2, startVerseId: 36, verseCount: 17 }],
        ["jude 1", { bookName: "Jude", chapterNumber: 1, startVerseId: 53, verseCount: 25 }],
        ["philemon 1", { bookName: "Philemon", chapterNumber: 1, startVerseId: 78, verseCount: 25 }],
        ["mark 2", { bookName: "Mark", chapterNumber: 2, startVerseId: 103, verseCount: 28 }],
        ["job 1", { bookName: "Job", chapterNumber: 1, startVerseId: 131, verseCount: 22 }],
        ["acts 3", { bookName: "Acts", chapterNumber: 3, startVerseId: 153, verseCount: 26 }],
        ["habakkuk 2", { bookName: "Habakkuk", chapterNumber: 2, startVerseId: 179, verseCount: 20 }],
        ["exodus 3", { bookName: "Exodus", chapterNumber: 3, startVerseId: 199, verseCount: 22 }],
        ["isaiah 46", { bookName: "Isaiah", chapterNumber: 46, startVerseId: 221, verseCount: 13 }]
    ]),
    bookNames: ["John", "Song of Solomon", "Jude", "Philemon", "Mark", "Job", "Acts", "Habakkuk", "Exodus", "Isaiah"],
    refRegex: /\b(John|Song of Solomon|Jude|Philemon|Mark|Job|Acts|Habakkuk|Exodus|Isaiah)\s+(\d+)(?:[:.](\d+)(?:-(\d+))?)?\b/giu
}

describe("phoneticCorrector & BCV English Scripture Parser", () => {
    it("corrects phonetic theological proper nouns", () => {
        expect(correctTheologicalTerms("let us read have a cook chapter 2")).toBe("let us read Habakkuk chapter 2")
        expect(correctTheologicalTerms("turn to nebuchadnezzar and colosians")).toBe("turn to Nebuchadnezzar and Colossians")
        expect(correctTheologicalTerms("we are cooking dinner today")).toBe("we are cooking dinner today")
    })

    it("parses multi-word books, single-chapter books, ranges, and reversed references via bcv_parser", () => {
        expect(parseEnglishBcvReferences("look at Song of Solomon 2:1", englishCacheData)[0]?.ref).toBe("Song of Solomon 2:1")
        expect(parseEnglishBcvReferences("read Jude 24 together", englishCacheData)[0]?.ref).toBe("Jude 1:24")
        expect(parseEnglishBcvReferences("open Philemon 6", englishCacheData)[0]?.ref).toBe("Philemon 1:6")
        expect(parseEnglishBcvReferences("John 3:16-18", englishCacheData)[0]?.ref).toBe("John 3:16-18")
        expect(parseEnglishBcvReferences("verse 16 of John chapter 3", englishCacheData)[0]?.ref).toBe("John 3:16")
    })

    it("guards ambiguous everyday phrases while allowing explicit or cued scripture references", () => {
        const detector = new BibleSearchDetector(englishCacheData)
        expect(detector.findReferenceMatch("give me a mark 2 please")).toBeNull()
        expect(detector.findReferenceMatch("starting my job 1 tomorrow")).toBeNull()
        expect(detector.findReferenceMatch("the play has acts 3 and 4")).toBeNull()

        expect(detector.findReferenceMatch("turn to Mark 2")?.content).toBe("Mark 2:1")
        expect(detector.findReferenceMatch("Mark 2:5")?.content).toBe("Mark 2:5")
        expect(detector.findReferenceMatch("Jude 24")?.content).toBe("Jude 1:24")
        expect(detector.findReferenceMatch("Song of Solomon 2:1")?.content).toBe("Song of Solomon 2:1")
    })

    it("recovers distorted accented Bible book and verse phrases while preserving everyday speech", async () => {
        const colCache: BibleCacheData = {
            ...englishCacheData,
            referenceIndex: new Map([
                ...englishCacheData.referenceIndex.entries(),
                ["colossians 1", { bookName: "Colossians", chapterNumber: 1, startVerseId: 250, verseCount: 29 }],
                ["colossians 2", { bookName: "Colossians", chapterNumber: 2, startVerseId: 279, verseCount: 23 }]
            ]),
            bookNames: [...englishCacheData.bookNames, "Colossians"]
        }
        const detector = new BibleSearchDetector(colCache)

        const m1 = await detector.search("Estudosh chapter three verse four", "")
        expect(m1?.content).toBe("Exodus 3:4")
        expect(m1?.confidence).toBeGreaterThanOrEqual(95)

        const m2 = await detector.search("Esodo chapter three verse four", "")
        expect(m2?.content).toBe("Exodus 3:4")

        const m3 = await detector.search("It's a door shutter traversal", "")
        expect(m3?.content).toBe("Exodus 3:4")

        const m4 = await detector.search("gave it isaiah 46 his mind to them", "")
        expect(m4?.content).toBe("Isaiah 46:12")

        const m5 = await detector.search("open John 3 first 16", "")
        expect(m5?.content).toBe("John 3:16")

        const m6 = await detector.search("That's why the Word of God tells us collosions one and  nine", "")
        expect(m6?.content).toBe("Colossians 1:9")
        expect(m6?.confidence).toBeGreaterThanOrEqual(95)

        const m7 = await detector.search("That's why the worord of God tells us collllsiions one and  nine", "")
        expect(m7?.content).toBe("Colossians 1:9")

        const m8 = await detector.search("read colliosn one vs 9", "")
        expect(m8?.content).toBe("Colossians 1:9")

        // Negative false-positive guards
        expect(correctTheologicalTerms("let us look at the next chapter 3")).toBe("let us look at the next chapter 3")
        expect(correctTheologicalTerms("Jesus spoke in John 3 to them about faith")).toBe("Jesus spoke in John 3 to them about faith")
    })

    it("parses space/comma verse pairs (Luke 9 1 and 2) while keeping two-chapter Genesis 1 and 2 intact", () => {
        const lukeCache: BibleCacheData = {
            ...englishCacheData,
            referenceIndex: new Map([
                ...englishCacheData.referenceIndex.entries(),
                ["luke 9", { bookName: "Luke", chapterNumber: 9, startVerseId: 300, verseCount: 62 }],
                ["genesis 1", { bookName: "Genesis", chapterNumber: 1, startVerseId: 362, verseCount: 31 }],
                ["genesis 2", { bookName: "Genesis", chapterNumber: 2, startVerseId: 393, verseCount: 25 }]
            ]),
            bookNames: [...englishCacheData.bookNames, "Luke", "Genesis"]
        }
        expect(normalizeReferences("luke 9 1 and 2", lukeCache)).toBe("luke 9:1-2")
        expect(normalizeReferences("luke 9, 1 and 2", lukeCache)).toBe("luke 9:1-2")
        expect(normalizeReferences("luke 9:1 and 2", lukeCache)).toBe("luke 9:1-2")
        expect(normalizeReferences("genesis 1 and 2", lukeCache)).toBe("genesis 1 and 2")
    })

    it("deduplicates ASR chapter/verse stutters and normalizes framed number cues safely", () => {
        expect(normalizeReferences("John chapter chapter 3 verse verse 16", englishCacheData)).toBe("John 3:16")
        expect(normalizeReferences("number 19", englishCacheData)).toBe("verse 19")
        expect(normalizeReferences("now first 19", englishCacheData)).toBe("now verse 19")
        expect(normalizeReferences("vest 19", englishCacheData)).toBe("verse 19")

        // Prose guards remain untouched
        expect(normalizeReferences("the first 3 things God said", englishCacheData)).toBe("the first 3 things God said")
        expect(normalizeReferences("the number 1 reason why", englishCacheData)).toBe("the number 1 reason why")
    })

    it("resolves Nigerian/African TH-stopping, split multi-word book mishearings, and ministry proper nouns safely", () => {
        const extendedCache: BibleCacheData = {
            ...englishCacheData,
            referenceIndex: new Map([
                ...englishCacheData.referenceIndex.entries(),
                ["1 samuel 16", { bookName: "1 Samuel", chapterNumber: 16, startVerseId: 400, verseCount: 23 }],
                ["deuteronomy 8", { bookName: "Deuteronomy", chapterNumber: 8, startVerseId: 430, verseCount: 20 }],
                ["1 thessalonians 5", { bookName: "1 Thessalonians", chapterNumber: 5, startVerseId: 460, verseCount: 28 }],
                ["1 john 4", { bookName: "1 John", chapterNumber: 4, startVerseId: 490, verseCount: 21 }]
            ]),
            bookNames: [...englishCacheData.bookNames, "1 Samuel", "Deuteronomy", "1 Thessalonians", "1 John"]
        }

        expect(normalizeReferences(normalizeNumbers(normalizeMishearingsForReference("first samaritan chapter 16 verse 7")), extendedCache)).toContain("1 samuel 16:7")
        expect(normalizeReferences(normalizeNumbers(normalizeMishearingsForReference("do the run on me chapter 8 verse 18")), extendedCache)).toContain("deuteronomy 8:18")
        expect(normalizeReferences(normalizeNumbers(normalizeMishearingsForReference("first the salonians chapter 5 verse 18")), extendedCache)).toContain("1 thessalonians 5:18")
        expect(normalizeReferences(normalizeNumbers(normalizeMishearingsForReference("first join chapter 4 verse 4")), extendedCache)).toContain("1 john 4:4")

        const detector = new BibleSearchDetector(extendedCache)
        expect(detector.findReferenceMatch(normalizeReferences(normalizeNumbers(normalizeMishearingsForReference("first samaritan chapter 16 verse 7")), extendedCache))?.content).toBe("1 Samuel 16:7")

        // Theological & Sunday sermon repairs (everyday speech stays clean)
        expect(correctTheologicalTerms("Read Rhapsody of Reality at Canaan Land during Shilo")).toBe("Read Rhapsody of Realities at Canaanland during Shiloh")
        expect(correctTheologicalTerms("Right justness through the Spirit of adaption")).toBe("righteousness through the Spirit of adoption")
        expect(correctTheologicalTerms("I have a cup of coffee this morning")).toBe("I have a cup of coffee this morning")
    })
})

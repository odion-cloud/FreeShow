import { describe, expect, it } from "vitest"
import { fuseBm25Rrf, indexBibleForFts, queryBibleFts } from "./fts5BibleSearch"

describe("Phase 3 FTS5 BM25 + RRF Bible Search", () => {
    it("indexes scriptures into SQLite FTS5 and ranks exact phrases, negations, and context proximately", () => {
        const dbPath = ":memory:"
        const indexed = indexBibleForFts(
            "kjv-test",
            [
                {
                    bookNum: 45,
                    bookName: "Romans",
                    chapter: 12,
                    verse: 2,
                    text: "And be not conformed to this world: but be ye transformed by the renewing of your mind."
                },
                {
                    bookNum: 20,
                    bookName: "Proverbs",
                    chapter: 4,
                    verse: 7,
                    text: "Wisdom is the principal thing; therefore get wisdom: and with all thy getting get understanding."
                },
                {
                    bookNum: 51,
                    bookName: "Colossians",
                    chapter: 1,
                    verse: 9,
                    text: "For this cause we also, since the day we heard it, do not cease to pray for you, and to desire that ye might be filled with the knowledge of his will in all wisdom and spiritual understanding."
                },
                {
                    bookNum: 19,
                    bookName: "Psalms",
                    chapter: 92,
                    verse: 10,
                    text: "But my horn shalt thou exalt like the horn of an unicorn: I shall be anointed with fresh oil."
                }
            ],
            dbPath
        )

        expect(indexed.indexed).toBe(true)
        expect(indexed.count).toBe(4)

        // Tier 1 exact phrase match preserves negations ("not conformed")
        const romHits = queryBibleFts("kjv-test", "be not conformed to this world", { dbPath })
        expect(romHits[0]?.ref).toBe("Romans 12:2")
        expect(romHits[0]?.isExactPhrase).toBe(true)
        expect(romHits[0]?.confidence).toBeGreaterThanOrEqual(92)

        // Tier 2 AND + Context book proximity distinguishes Proverbs 4:7 vs Colossians 1:9 cleanly
        const wisdomHits = queryBibleFts("kjv-test", "all wisdom and spiritual understanding", {
            dbPath,
            contextBook: "Colossians",
            contextChapter: 1
        })
        expect(wisdomHits[0]?.ref).toBe("Colossians 1:9")

        // Tier 3 OR paraphrase match finds anointed fresh oil even with alternate words
        const oilHits = queryBibleFts("kjv-test", "anointed fresh oil horn", { dbPath })
        expect(oilHits[0]?.ref).toBe("Psalms 92:10")
    })

    it("rejects common-word OR false matches like Luke 22:58 / Luke 8:11 / Proverbs 7:1 during sermon narrative", () => {
        const dbPath = ":memory:"
        indexBibleForFts(
            "kjv-false-guard",
            [
                { bookNum: 42, bookName: "Luke", chapter: 22, verse: 58, text: "And after a little while another saw him, and said, Thou art also of them. And Peter said, Man, I am not." },
                { bookNum: 42, bookName: "Luke", chapter: 8, verse: 11, text: "Now the parable is this: The seed is the word of God." },
                { bookNum: 20, bookName: "Proverbs", chapter: 7, verse: 1, text: "My son, keep my words, and lay up my commandments with thee." },
                { bookNum: 42, bookName: "Luke", chapter: 17, verse: 18, text: "There are not found that returned to give glory to God, save this stranger." }
            ],
            dbPath
        )

        const noisyNarrative = "give glory to God Jesus looked at him and said none has come except another man word"
        const hits = queryBibleFts("kjv-false-guard", noisyNarrative, { dbPath, contextBook: "Luke", contextChapter: 17 })
        expect(hits.some((h) => h.ref === "Luke 22:58")).toBe(false)
        expect(hits.some((h) => h.ref === "Luke 8:11")).toBe(false)
        expect(hits.some((h) => h.ref === "Proverbs 7:1")).toBe(false)
    })

    it("fuses multiple BM25 ranks deterministically via fuseBm25Rrf", () => {
        const fused = fuseBm25Rrf(
            [
                { ref: "Hebrews 11:1", bookName: "Hebrews", chapter: 11, verse: 1, rank: 0, isExactPhrase: true },
                { ref: "Hebrews 11:6", bookName: "Hebrews", chapter: 11, verse: 6, rank: 1, isExactPhrase: false }
            ],
            "Hebrews",
            11
        )
        expect(fused[0].ref).toBe("Hebrews 11:1")
        expect(fused[0].score).toBeGreaterThan(fused[1].score)
    })
})


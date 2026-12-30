import { describe, expect, it } from "vitest"
import {
    formatTranscriptAsTextbookNote,
    isValidLlmNoteDocument,
    noteDocumentToHtml,
    noteDocumentToPlainText,
    noteSectionToPlainText,
    polishSermonPointEntries,
    trimWordsTail
} from "./noteFormatter"

describe("summaryNotes textbook formatter", () => {
    it("cleans spoken fillers and organizes headings, subheadings, paragraphs, and scriptures", () => {
        const raw =
            "um, you know, point number one is that faith brings peace in the storm. we often worry when circumstances change. turn with me to Philippians 4:6 where paul teaches us to pray. secondly, gratitude guards your heart and mind every single day."
        const doc = formatTranscriptAsTextbookNote(raw)

        expect(doc.mode).toBe("local")
        expect(doc.sourceWords).toBeGreaterThan(20)
        expect(doc.title.length).toBeGreaterThan(5)
        expect(doc.title).not.toMatch(/^Study Notes:/i)
        expect(doc.sections.length).toBeGreaterThanOrEqual(1)
        expect(doc.sections[0].heading.length).toBeGreaterThan(3)
        expect(doc.sections[0].subheading).toBeTruthy()
        const combinedBody = [...(doc.sections[0].bullets || []), ...doc.sections[0].paragraphs].join(" ")
        expect(combinedBody).not.toMatch(/\bum\b|\byou know\b/i)
        const allSectionRefs = doc.sections.flatMap((s) => s.scriptures || [])
        expect(allSectionRefs).toContain("Philippians 4:6")

        const secText = doc.sections.map((s) => noteSectionToPlainText(s)).join("\n")
        expect(secText).toContain(doc.sections[0].heading)
        expect(secText).toContain("Philippians 4:6")

        const fullText = noteDocumentToPlainText(doc)
        expect(fullText).toContain(doc.title)
    })

    it("handles empty transcript gracefully", () => {
        const doc = formatTranscriptAsTextbookNote("")
        expect(doc.sections).toHaveLength(0)
        expect(doc.title).toBe("Sermon Study Notes")
    })

    it("generates escaped semantic HTML for Google-Meet-style Tiptap rendering", () => {
        const doc = formatTranscriptAsTextbookNote(
            "Point number one is grace changes everything. Turn to Ephesians 2:8 for clarity."
        )
        const html = noteDocumentToHtml(doc)
        expect(html).toContain("<h1>")
        expect(html).toContain("<h2>")
        expect(html).toContain("<p>")
        expect(html).toContain("Ephesians 2:8")
    })

    it("applies all 5 rules in polishSermonPointEntries quickly", () => {
        const entries = [
            "1. saved by grace and",
            "2. walk by faith because God is faithful."
        ]
        const polished = polishSermonPointEntries(entries)
        expect(polished).toHaveLength(2)
        expect(polished[0].polishedText.startsWith("1. ")).toBe(true)
        expect(polished[0].polishedText.endsWith(".")).toBe(true)
        expect(polished[0].scriptures).toContain("Ephesians 2:8-9")
        expect(polished[1].polishedText).toBe("2. Walk by faith because God is faithful.")
        expect(polished[1].scriptures).toContain("Hebrews 11:1")
    })

    it("renders WSF Teaching Outline elements with inline Bible verse quotes and closing declaration", () => {
        const html = noteDocumentToHtml({
            title: "The Habit of Gratitude",
            seriesFocus: "Prophetic Focus: I AM REDEEMED FOR THE TOPMOST TOP",
            anchorScripture: "Matthew 5:14",
            subtitle: "Gratitude preserves, multiplies, and perfects blessings.",
            closingDeclaration: "You will begin to succeed in succession!",
            updatedAt: Date.now(),
            sourceWords: 120,
            mode: "llm",
            sections: [
                {
                    id: "s1",
                    heading: "The Example of David",
                    scriptures: ["Psalm 34:1"],
                    verseQuotes: [{ ref: "Psalm 34:1", text: "I will bless the LORD at all times." }],
                    bullets: ["David was a joyful keeper of sheep."],
                    paragraphs: ["Only the truly grateful ever become great."]
                }
            ]
        })

        expect(html).toContain("Prophetic Focus: I AM REDEEMED FOR THE TOPMOST TOP")
        expect(html).toContain("Matthew 5:14")
        expect(html).toContain("<blockquote><p><em><strong>Psalm 34:1</strong> I will bless the LORD at all times.</em></p></blockquote>")
        expect(html).toContain("<ul><li>David was a joyful keeper of sheep.</li></ul>")
        expect(html).toContain("Declaration:</strong> <em>You will begin to succeed in succession!</em>")
    })

    it("repairs ASR scripture distortions in fallback notes and extracts projection points", () => {
        const doc = formatTranscriptAsTextbookNote(
            "Point number one is spiritual understanding unlocks dominion. The Word of God tells us clusions one and se nine. Remember this wisdom is the principal thing in proides ver seven."
        )
        const text = noteDocumentToPlainText(doc)
        expect(text).toContain("Colossians")
        expect(doc.points?.length).toBeGreaterThanOrEqual(1)
    })

    it("keeps visible transcript trimmed cleanly while formatting long offline sermons consistently", () => {
        const longWords = Array.from({ length: 420 }, (_, i) => `word${i + 1}`).join(" ")
        const trimmed = trimWordsTail(longWords, 200)
        expect(trimmed.split(/\s+/)).toHaveLength(200)
        expect(trimmed.startsWith("word221 ")).toBe(true)
        expect(trimmed.endsWith("word420")).toBe(true)

        const repeatedSentences = Array.from(
            { length: 45 },
            (_, i) => `Point ${i + 1} teaches that thanksgiving provokes divine intervention in Romans 8:28.`
        ).join(" ")
        const doc = formatTranscriptAsTextbookNote(repeatedSentences)
        expect(doc.sections.length).toBeGreaterThanOrEqual(10)
        expect(doc.mode).toBe("local")
    })

    it("repairs noisy Thanksgiving & Ten Lepers transcripts offline, strips banter points, and attaches related scriptures", () => {
        const realExcerpt =
            "N of those mysteries must be depend The dee power understand undering the greater our res And I believe that that's what God is doing ' doing yet again in bringing us to examine the object of Thankksgiving A simple mystery of the kingdom that has the capacity to produce on usual results My prayers are for each one of us If you believe He say aloud d man I said, after this service thanksgiving will become our lifestyle Now by way of introduction is important to note that when we give God thanks for what he has done, scripturally we remind him of what is remaining to be done the things that are yet to be addressed When the one leopard returned to give the gled to go for what he had seen he said when his soil was cleansed you ret tone that with a loud voice give glory to God Jesus looked at him and said, were they not ten that were cleansed. We are denying Stanger He said Now c your feet as made you whole or complete So when they came to Jesus he cleansse them When they return, when this one returned t to give things a perfected de it completed what was left to be done thanking him for what he has done Our appearance in gratude A attitude reminds him of the things that are yet to be done for us And as we reton and giving him things that things that are left to be done. He steps in to do them The good newness for somebody heing my voice is that these last few days of this year will still be the best days for you"

        const doc = formatTranscriptAsTextbookNote(realExcerpt)
        const plain = noteDocumentToPlainText(doc)

        expect(doc.title).toContain("Thanksgiving")
        expect(doc.title).not.toContain("must depend The dee")
        expect(plain).not.toMatch(/Thankksgiving|aloud d man|good newness|heing my voice|understand undering|leopard/i)
        expect(plain).toContain("leper")
        expect(doc.suggestedScriptures).toEqual(
            expect.arrayContaining(["Luke 17:17", "1 Thessalonians 5:18", "Psalm 100:4"])
        )
        const pointsText = (doc.points || []).map((p) => p.text).join(" | ")
        expect(pointsText).not.toMatch(/say aloud|aloud d man|If you believe/i)
        expect((doc.points || []).length).toBeGreaterThanOrEqual(2)
    })

    it("merges accidental mid-sentence Parakeet period splits like 'spiritual. understanding' and repairs Proverbs/Colossians typos", () => {
        const doc = formatTranscriptAsTextbookNote(
            "They said, we want I you to Noises wheel We want you to have wisdom on how to apply wheel. But most important we need you to have spiritual. understanding This is why the worord tells us him provides forver seven is the wisdom is the principath Is it their fault get wisdom And in all you're getting get understanding."
        )
        const plain = noteDocumentToPlainText(doc)
        expect(plain).toContain("know His will")
        expect(plain).toContain("spiritual understanding")
        expect(plain).toContain("Proverbs 4:7")
        expect((doc.points || []).some((p) => /spiritual\.$/.test(p.text))).toBe(false)
    })

    it("repairs Ten Lepers & Christry/onusual/get team ASR errors and filters 'My prayers are for each one of us'", () => {
        const doc = formatTranscriptAsTextbookNote(
            "A simple mystery of the kingdom that has the capacity to produce onusual results. My prayers are for each one of us. When his soil was cleansed it tone that with loud voice give glory to God Jesus looked at him and said were they not ten that were cleosed. We are denied None has come to give glory to God except this stanger. And in all you get team get understanding So understanding becomes so vital in our Christry."
        )
        const plain = noteDocumentToPlainText(doc)
        expect(plain).toContain("unusual results")
        expect(plain).toContain("getting")
        expect(plain).toContain("Christianity")
        expect(plain).not.toMatch(/\bonusual\b|\bcleosed\b|\bChristry\b|\bget team\b/i)
        expect((doc.points || []).some((p) => /My prayers? are for each one/i.test(p.text))).toBe(false)
    })

    it("rejects 0.5B Brain prompt-leak, repetition loops, and ungrounded generic essays via isValidLlmNoteDocument", () => {
        const transcript =
            "Now by way of introduction it is important to note that thanksgiving reminds God of what is remaining to be done. When the one leper returned to give glory to God Jesus asked were there not ten cleansed."

        const leakedPromptDoc = {
            title: "The Name of Jesus Christ",
            updatedAt: Date.now(),
            sourceWords: 40,
            mode: "llm" as const,
            sections: [
                {
                    id: "s1",
                    heading: "Section or Point Heading (include inline ref if tied to a passage e.g. The Habit of Gratitude - Colossians 1:9)",
                    paragraphs: ["Thanksgiving reminds God of what is remaining to be done."]
                }
            ]
        }
        expect(isValidLlmNoteDocument(leakedPromptDoc, transcript)).toBe(false)

        const loopingEssayDoc = {
            title: "The Name of Jesus Christ",
            updatedAt: Date.now(),
            sourceWords: 40,
            mode: "llm" as const,
            sections: [
                {
                    id: "s1",
                    heading: "The Centrality of Christ",
                    paragraphs: [
                        "The name of Jesus Christ is the one who is the source of all that is good and right in the world, and who is the one who is the source of all that is good and right in the world, and who is the one who is the source of all that is good and right in the world."
                    ]
                }
            ]
        }
        expect(isValidLlmNoteDocument(loopingEssayDoc, transcript)).toBe(false)

        const validDoc = {
            title: "Understanding the Mystery of Thanksgiving",
            updatedAt: Date.now(),
            sourceWords: 40,
            mode: "llm" as const,
            sections: [
                {
                    id: "s1",
                    heading: "The Grateful Leper — Luke 17:17-19",
                    paragraphs: ["Thanksgiving reminds God of what remains to be done, just as the one leper returned to give glory to God."]
                }
            ]
        }
        expect(isValidLlmNoteDocument(validDoc, transcript)).toBe(true)
    })

    it("keeps titles stable across incremental live updates, avoids bullet/paragraph duplication, and attaches sustainer scriptures", () => {
        const first = formatTranscriptAsTextbookNote(
            "Who is your sustainer? Who has been your provider? Thank the sustainer of your life and thank Him for being our present help in time of need."
        )
        expect(first.title).toContain("Sustainer")
        expect(first.suggestedScriptures).toEqual(expect.arrayContaining(["Psalm 55:22", "Psalm 46:1"]))

        const updated = formatTranscriptAsTextbookNote(
            "Who is your sustainer? Who has been your provider? Thank the sustainer of your life. Turn with me to 1 Peter 3:15 where we must be ready to give an answer.",
            { existingTitle: first.title }
        )
        expect(updated.title).toBe(first.title)

        for (const sec of updated.sections) {
            const bulletSet = new Set(sec.bullets || [])
            for (const p of sec.paragraphs) {
                expect(bulletSet.has(p)).toBe(false)
            }
        }
    })
})

import type { BibleCacheData } from "./BibleCacheManager"
import { CHAPTER_PATTERN, JOINER_PATTERN, normalizeBookName, OF_PATTERN, ORDINAL_PREFIX_PATTERN, PSALM_NORMALIZATION_MAP, PSALM_PATTERN, RANGE_PATTERN, THE_PATTERN, VERSE_PATTERN } from "./referenceDictionary"

const STRAY_VERSE_WORDS_RE = /^(?:verses|verse|ver|ves|vs)$/i

/**
 * Strips accidental stray "verse" directly preceding a known Bible book name
 * (e.g. "go back to verse Romans 5 ver 2" -> "go back to Romans 5 ver 2").
 */
export function stripStrayLeadingVerseBeforeBook(text: string, bookNames: string[] = []): string {
    if (!text) return text
    const candidates = Array.from(
        new Set([
            ...bookNames.map((b) => b.trim()).filter(Boolean),
            ...Object.keys(PSALM_NORMALIZATION_MAP),
            "psalm",
            "genesis",
            "exodus",
            "leviticus",
            "numbers",
            "deuteronomy",
            "joshua",
            "judges",
            "ruth",
            "samuel",
            "kings",
            "chronicles",
            "ezra",
            "nehemiah",
            "esther",
            "job",
            "psalms",
            "proverbs",
            "ecclesiastes",
            "song of solomon",
            "isaiah",
            "jeremiah",
            "lamentations",
            "ezekiel",
            "daniel",
            "hosea",
            "joel",
            "amos",
            "obadiah",
            "jonah",
            "micah",
            "nahum",
            "habakkuk",
            "zephaniah",
            "haggai",
            "zechariah",
            "malachi",
            "matthew",
            "mark",
            "luke",
            "john",
            "acts",
            "romans",
            "corinthians",
            "galatians",
            "ephesians",
            "philippians",
            "colossians",
            "thessalonians",
            "timothy",
            "titus",
            "philemon",
            "hebrews",
            "james",
            "peter",
            "jude",
            "revelation"
        ])
    )
        .sort((a, b) => b.length - a.length)
        .map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))

    if (!candidates.length) return text
    const bookAlternation = `(?:(?:[1-3]|${ORDINAL_PREFIX_PATTERN})\\s+)?(?:${candidates.join("|")})`
    const strayRe = new RegExp(`\\b(?:${VERSE_PATTERN})\\s+(?=${bookAlternation}\\b)`, "giu")
    return text.replace(strayRe, (matched) => (STRAY_VERSE_WORDS_RE.test(matched.trim()) ? "" : matched))
}

export function normalizeReferences(text: string, cacheData: BibleCacheData): string {
    let normalized = stripStrayLeadingVerseBeforeBook(text, cacheData.bookNames)

    // 0. Deduplicate ASR keyword stutters ("verse verse 19" -> "verse 19", "chapter chapter 18" -> "chapter 18")
    normalized = normalized.replace(new RegExp(`\\b(${VERSE_PATTERN})\\s+\\1\\s+(?=\\d)`, "giu"), "$1 ")
    normalized = normalized.replace(new RegExp(`\\b(${CHAPTER_PATTERN})\\s+\\1\\s+(?=\\d)`, "giu"), "$1 ")

    // 0b. Normalize "number 19" / "no. 19" and ASR verse-slot slips ("vest 19", "ves 19", "first 19", "worth 19")
    // strictly inside standalone / focus-cued positions when not followed by prose unit nouns.
    const proseUnitLookahead =
        "(?!\\s*(?:things?|points?|items?|reasons?|ways?|steps?|years?|days?|weeks?|months?|hours?|minutes?|seconds?|times?|percent|dollars?|cents?|pounds?|euros?|naira|centur(?:y|ies)|places?|books?|chapters?|am|pm|o'clock|of\\b))"
    normalized = normalized.replace(
        new RegExp(`(?:^|(?<=[.,;!?\\n]\\s*)|(?<=\\b(?:and|now|then|so|please|let'?s|go\\s+(?:back\\s+)?to|jump\\s+to|turn\\s+to|move\\s+to|drop\\s+(?:down\\s+)?to|skip\\s+to|look\\s+at|read|see|give\\s+me|show\\s+(?:me|us)|in|at|to)\\s+))(?:number|no\\.?)\\s+(\\d+)\\b${proseUnitLookahead}`, "giu"),
        "verse $1"
    )
    normalized = normalized.replace(
        new RegExp(`(?:^|(?<=[.,;!?\\n]\\s*)|(?<=\\b(?:go\\s+(?:back\\s+)?to|jump\\s+to|turn\\s+to|move\\s+to|look\\s+at|read|give\\s+me|show\\s+(?:me|us)|now|and|then)\\s+))(?:vest|ves|worth|first)\\s+(\\d+)\\b${proseUnitLookahead}`, "giu"),
        "verse $1"
    )

    // 1. Remove punctuation that breaks numbered books and normalize ordinal book prefixes (e.g., "1, john 4" or "first, john" -> "1 john")
    // Scope to actual numbered Bible book names so clause commas like "verse 1, go back to..." stay intact.
    normalized = normalized.replace(
        new RegExp(`\\b([1-3]|${ORDINAL_PREFIX_PATTERN})\\s*[,.\\-_]\\s*(sam(?:uel)?|k(?:in)?gs?|chr(?:onicles)?|cor(?:inth(?:ians|er|iens|ios))?|thess?(?:alonians)?|tim(?:othy|ot[eh]o?)?|pet(?:er|rus|ro|re)?|joh(?:n|annes)|j[ae]an|juan|mosebok|kongebok|krønikebok|samuelsbok|moses?|k[oö]nige|chronik|korinther)\\b`, "giu"),
        "$1 $2"
    )
    normalized = normalized.replace(new RegExp(`\\b(${ORDINAL_PREFIX_PATTERN})\\s+([\\p{L}]+)`, "giu"), (match) => normalizeBookName(match))

    // 2. Normalize plural or localized book names (e.g., "Psalms" -> "Psalm")
    for (const [plural, singular] of Object.entries(PSALM_NORMALIZATION_MAP)) {
        normalized = normalized.replace(new RegExp(`\\b${plural}\\b`, "giu"), singular)
    }

    // 3. Inverted structure: "verse 16 of John chapter 3" or "16th verse of John chapter 3" -> "John 3:16"
    const invertedRegex = new RegExp(`\\b(?:(?:${THE_PATTERN})\\s+)?(?:${VERSE_PATTERN})?\\s*(\\d+)\\s+(?:(?:${VERSE_PATTERN})\\s+)?(?:${OF_PATTERN})\\s+((?:[1-3]\\s+)?[\\p{L}]+?)(?:\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d+)\\b`, "giu")
    normalized = normalized.replace(invertedRegex, (_, verse, book, chap) => {
        const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
        return `${cleanBook} ${chap}:${verse}`
    })

    // 4. Trailing verse ordinal/word: "John chapter 3, the 16th verse" -> "John 3:16"
    const trailingVerseRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+?)(?:\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d+)[,\\s]+(?:(?:${THE_PATTERN})\\s+)?(\\d+)\\s+(?:${VERSE_PATTERN})\\b`, "giu")
    normalized = normalized.replace(trailingVerseRegex, (_, book, chap, verse) => {
        const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
        return `${cleanBook} ${chap}:${verse}`
    })

    // 4b. Conversational pre-posed ordinal verse ("the 3 verse" from "the third verse", "at 2 verse") -> "verse 3"
    // Require pre-determiner/focus word AND ensure NOT followed by another number (protects "John chapter 3 verse 16").
    const ordinalBeforeVerseRegex = new RegExp(`\\b(?:(?:${THE_PATTERN})|to|at|see|read|me|us|up)\\s+(\\d+)\\s+(${VERSE_PATTERN})\\b(?!\\s*(?:${OF_PATTERN}\\b|\\d))`, "giu")
    normalized = normalized.replace(ordinalBeforeVerseRegex, (match, num) => {
        const prefix = match.split(/\s+/)[0].toLowerCase()
        const keepWord = new RegExp(`^(?:${THE_PATTERN})$`, "i").test(prefix) ? "" : `${prefix} `
        return `${keepWord}verse ${num}`
    })

    // 5. Ordinal chapter structure: "the 8th chapter of Romans" -> "Romans 8"
    const ordinalChapterRegex = new RegExp(`\\b(?:(?:${THE_PATTERN})\\s+)?(\\d+)\\s+(?:${CHAPTER_PATTERN}|${PSALM_PATTERN})\\s+(?:${OF_PATTERN})\\s+((?:[1-3]\\s+)?[\\p{L}]+)\\b`, "giu")
    normalized = normalized.replace(ordinalChapterRegex, "$2 $1")

    // 6. Ordinal psalm phrasing: "the 23rd psalm" -> "Psalm 23"
    const ordinalPsalmRegex = new RegExp(`\\b(?:(?:${THE_PATTERN})\\s+)?(\\d+)\\s+(${PSALM_PATTERN})\\b`, "giu")
    normalized = normalized.replace(ordinalPsalmRegex, "$2 $1")

    // 7. Single-chapter book handler: convert "Philemon verse 6" -> "Philemon 1:6" (never override "<Book> <chap> verse <num>")
    const singleChapterRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+)\\s+(?:${VERSE_PATTERN})?\\s*(\\d+)\\b(?!\\s*(?:[:.\\d]|(?:${VERSE_PATTERN})\\b))`, "giu")
    normalized = normalized.replace(singleChapterRegex, (match, book, num) => {
        if (isSingleChapterBook(book, cacheData)) {
            return `${book} 1:${num}`
        }
        return match
    })

    // 7b. Recover ASR pause splits across book+chapter and verse:
    // e.g. "John chapter 3. 3 verse 16", "Romans chapter 5, 5 verse 2", or "Genesis chapter. to 1 verse 1"
    const cutToChapterVerseRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+)\\s+(?:${CHAPTER_PATTERN})[.,;\\s]+to\\s+(\\d+)\\s+(?:${VERSE_PATTERN})\\s+(\\d+)(?:\\s*(?:[-–—]|${RANGE_PATTERN})\\s*(\\d+))?\\b`, "giu")
    normalized = normalized.replace(cutToChapterVerseRegex, (_, book, chap, vStart, vEnd) =>
        vEnd ? `${book.trim()} ${chap}:${vStart}-${vEnd}` : `${book.trim()} ${chap}:${vStart}`
    )
    const crossPauseRefRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+)(?:\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d+)[.,;]+\\s*(?:\\2\\s+)?(?:${VERSE_PATTERN})\\s+(\\d+)(?:\\s*(?:[-–—]|${RANGE_PATTERN})\\s*(\\d+))?\\b`, "giu")
    normalized = normalized.replace(crossPauseRefRegex, (_, book, chap, vStart, vEnd) => {
        const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
        return vEnd ? `${cleanBook} ${chap}:${vStart}-${vEnd}` : `${cleanBook} ${chap}:${vStart}`
    })

    // 7c. Heal ASR slip "1 and 12" -> "11-12" in scripture positions ("Isaiah 29:1 and 12" -> "Isaiah 29:11-12", "verse 1 and 12" -> "verse 11-12")
    normalized = normalized.replace(
        new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+)(?:\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d{1,3})(?:\\s*[:.,]\\s*|\\s+(?:(?:${VERSE_PATTERN})\\s+)?)1\\s+(?:${JOINER_PATTERN})\\s+12\\b`, "giu"),
        (match, book, chap) => {
            const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
            const chapterData = cacheData.referenceIndex.get(`${cleanBook.toLowerCase()} ${chap}`)
            if (chapterData && chapterData.verseCount < 12) return match
            return `${cleanBook} ${chap}:11-12`
        }
    )
    normalized = normalized.replace(new RegExp(`\\b(${VERSE_PATTERN})\\s+1\\s+(?:${JOINER_PATTERN})\\s+12\\b`, "giu"), "$1 11-12")

    // 8. Standard spoken reference conversion: "Mark chapter 8 and 22", "Luke 9 verse 1 and 2" or "Luke 9 1 and 2" -> "Luke 9:1-2"
    const standardRefRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+?)(?:\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d+)[,\\s]+((?:${JOINER_PATTERN})|(?:${VERSE_PATTERN}))\\s+(\\d+)(?:\\s*([-–—]|${RANGE_PATTERN}|${JOINER_PATTERN})\\s*(\\d+))?\\b`, "giu")
    normalized = normalized.replace(standardRefRegex, (match, book, chap, joiner, vStart, rangeSep, vEnd) => {
        const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
        const joinerStr = (joiner || "").toLowerCase()
        const isJoinerWord = new RegExp(`^(?:${JOINER_PATTERN})$`, "i").test(joinerStr)
        // "Genesis 1 and 2" is two chapters, not chapter 1 verse 2 (when there's no trailing verse pair)
        if (!vEnd && isJoinerWord && Number(vStart) === Number(chap) + 1) return match
        const s = Number(vStart)
        const e = vEnd ? Number(vEnd) : 0
        const sepIsJoiner = Boolean(rangeSep) && new RegExp(`^(?:${JOINER_PATTERN})$`, "i").test(rangeSep.trim())
        const maxSpan = sepIsJoiner ? 3 : 15
        if (e > s && e <= s + maxSpan) return `${cleanBook} ${chap}:${s}-${e}`
        return `${cleanBook} ${chap}:${s}`
    })

    // 8b. Existing "Book Chap:Verse and Verse2" (e.g. "Luke 9:1 and 2" -> "Luke 9:1-2", "Isaiah 29:11 and 12" -> "Isaiah 29:11-12")
    // Conjunction "and" only spans nearby verses (<=3) so unrelated/misheard distant numbers never merge into a wide range
    const colonAndVerseRegex = new RegExp(`\\b((?:[1-3]\\s+)?[\\p{L}]+)\\s+(\\d+):(\\d+)\\s+(?:${JOINER_PATTERN})\\s+(\\d+)\\b`, "giu")
    normalized = normalized.replace(colonAndVerseRegex, (match, book, chap, vStart, vEnd) => {
        const s = Number(vStart)
        const e = Number(vEnd)
        if (e > s && e <= s + 3) return `${book.trim()} ${chap}:${s}-${e}`
        return match
    })

    // 9. Safe dot/comma/space reference formatting: convert "Luke 9 1 and 2" -> "Luke 9:1-2", "1 Peter chapter 3 15 But sanctify" -> "1 Peter 3:15 But sanctify", "John 3.16" -> "John 3:16"
    const joinerAndRangeGroup = `${RANGE_PATTERN}|${JOINER_PATTERN}`
    const numberedBookAhead = "(?![1-3]\\s+(?:sam(?:uel)?|k(?:in)?gs?|chr(?:onicles)?|cor(?:inthians)?|thess(?:alonians)?|tim(?:othy)?|pet(?:er)?|john)\\b)"
    const proseUnitAhead =
        "(?!\\s+(?:days?|years?|weeks?|months?|hours?|minutes?|seconds?|times?|points?|things?|ways?|steps?|items?|reasons?|men|women|people|percent|dollars?|cents?|pounds?|euros?|naira|chapters?|books?|am|pm|o'clock)\\b)"
    const ambiguousBareBooks = new Set(["mark", "job", "acts", "numbers", "judges", "ruth"])
    normalized = normalized.replace(
        new RegExp(`(?<![:\\d])\\b((?:[1-3]\\s+)?[\\p{L}]+)(\\s+(?:${CHAPTER_PATTERN}))?\\s+(\\d+)([.,\\s]+)(\\d+)(?:\\s*([-–—]|${joinerAndRangeGroup})\\s*(\\d+))?\\b${proseUnitAhead}(?!:)`, "giu"),
        (match, book, chapWord, chap, sep, vStart, rangeSep, vEnd, offset, fullStr) => {
            const cleanBook = book.trim().replace(new RegExp(`\\s+(?:${CHAPTER_PATTERN})$`, "iu"), "")
            const afterMatch = fullStr.slice(offset + match.length)
            // Protect "1 John 4 1 Peter 3" so trailing "1" before a numbered book is never absorbed as verse 1
            if (!vEnd && /^[1-3]$/.test(vStart) && /^\s+(?:sam(?:uel)?|k(?:in)?gs?|chr(?:onicles)?|cor(?:inthians)?|thess(?:alonians)?|tim(?:othy)?|pet(?:er)?|john)\b/iu.test(afterMatch)) {
                return match
            }
            // Protect ambiguous everyday nouns ("the play has acts 3 and 4", "mark 2 5 tomorrow") when no "chapter" or punctuation separator was spoken
            if (!chapWord && !/[.,]/.test(sep) && ambiguousBareBooks.has(cleanBook.toLowerCase()) && /^\s+[\p{L}]/u.test(afterMatch)) {
                return match
            }
            void numberedBookAhead
            const refKey = `${cleanBook.toLowerCase()} ${chap}`
            const chapterData = cacheData.referenceIndex.get(refKey)
            if (chapterData) {
                const s = Number(vStart)
                const e = vEnd ? Number(vEnd) : 0
                const sepIsJoiner = Boolean(rangeSep) && new RegExp(`^(?:${JOINER_PATTERN})$`, "i").test(rangeSep.trim())
                const maxSpan = sepIsJoiner ? 3 : 15
                if (e > s && e <= chapterData.verseCount && e <= s + maxSpan) {
                    return `${cleanBook} ${chap}:${s}-${e}`
                }
                if (s >= 1 && s <= chapterData.verseCount) {
                    return `${cleanBook} ${chap}:${s}`
                }
            }
            return match
        }
    )

    // 10. Split concatenated 3- and 4-digit reference numbers (e.g., "John 316" -> "John 3:16", "Psalms 4610" -> "Psalms 46:10")
    normalized = normalized.replace(/\b((?:[1-3]\s+)?[\p{L}]+)\s+(\d{3,4})\b/giu, (match, book, digits) => {
        let chap = 0
        let verse = 0
        if (digits.length === 3) {
            chap = parseInt(digits.slice(0, 1), 10)
            verse = parseInt(digits.slice(1), 10)
        } else if (digits.length === 4) {
            chap = parseInt(digits.slice(0, 2), 10)
            verse = parseInt(digits.slice(2), 10)
        }

        const refKey = `${book.toLowerCase()} ${chap}`
        const chapterData = cacheData.referenceIndex.get(refKey)

        if (chapterData && verse >= 1 && verse <= chapterData.verseCount) {
            return `${book} ${chap}:${verse}`
        }

        return match
    })

    return normalized
}

// Resolves single-chapter books dynamically using reference index metadata.
function isSingleChapterBook(bookName: string, cacheData: BibleCacheData): boolean {
    const lowerBook = bookName.toLowerCase().trim()
    const chap1Key = `${lowerBook} 1`
    const chap2Key = `${lowerBook} 2`
    return cacheData.referenceIndex.has(chap1Key) && !cacheData.referenceIndex.has(chap2Key)
}

/////

// Parses a scripture reference string
function parseReference(ref: string) {
    // [Book Name] [Chapter]:[StartVerse](-[EndVerse])?
    const regex = /^((?:\d\s+)?[\p{L}\s]+)\s+(\d+):(\d+)(?:-(\d+))?$/u
    const match = ref.trim().match(regex)
    if (!match) return null

    const [, book, rawChapter, rawStart, rawEnd] = match

    const chapter = parseInt(rawChapter, 10)
    const startVerse = parseInt(rawStart, 10)
    const endVerse = rawEnd ? parseInt(rawEnd, 10) : startVerse

    if (chapter <= 0 || startVerse <= 0 || endVerse < startVerse) return null

    return { book: book.trim(), chapter, startVerse, endVerse }
}

// checks if containerRef is or has targetRef
// isReferenceWithin("Matthew 7:1-2", "Matthew 7:1-6") = true
// isReferenceWithin("Matthew 7:1-8", "Matthew 7:1-6") = false
export function isReferenceWithin(containerRef: string, targetRef: string): boolean {
    const target = parseReference(targetRef)
    const container = parseReference(containerRef)
    if (!target || !container) return false

    if (target.book.toLowerCase() !== container.book.toLowerCase() || target.chapter !== container.chapter) return false
    if (target.startVerse < container.startVerse) return false
    if (target.endVerse > container.endVerse) return false

    return true
}

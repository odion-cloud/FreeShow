import { bcv_parser } from "bible-passage-reference-parser/esm/bcv_parser.js"
import * as enLang from "bible-passage-reference-parser/esm/lang/en.js"
import { doubleMetaphone } from "double-metaphone"
import type { BibleCacheData } from "./BibleCacheManager"
import { resolveCanonicalBoundsCollision } from "./collisionResolver"
import { alignBookCandidate, alignChapterKeyword, repairAccentedBookAndVerseSlots } from "./phoneticAligner"

interface PhoneticGlossaryEntry {
    canonical: string
    compact: string
    primary: string
    secondary: string
}

export interface BcvParsedMatch {
    bookName: string
    chapter: number
    verse: number
    endVerse?: number
    ref: string
    confidence: number
    startIndex: number
    endIndex: number
}

// Biblical books, figures, places, theological & ministry terms frequently mangled by ASR.
const THEOLOGICAL_GLOSSARY: string[] = [
    "Habakkuk",
    "Nebuchadnezzar",
    "Melchizedek",
    "Thessalonians",
    "Colossians",
    "Philippians",
    "Ecclesiastes",
    "Deuteronomy",
    "Zephaniah",
    "Zechariah",
    "Malachi",
    "Leviticus",
    "Ephesians",
    "Galatians",
    "Corinthians",
    "Hezekiah",
    "Gethsemane",
    "Golgotha",
    "Pentecost",
    "Barnabas",
    "Nicodemus",
    "Jeremiah",
    "Ezekiel",
    "Obadiah",
    "Philemon",
    "Haggai",
    "Nahum",
    "Hosea",
    "Jehoshaphat",
    "Methuselah",
    "Zerubbabel",
    "Mephibosheth",
    "Bartholomew",
    "Nathanael",
    "Onesimus",
    "Sennacherib",
    "Artaxerxes",
    "Shadrach",
    "Meshach",
    "Abednego",
    "Capernaum",
    "Laodicea",
    "Bethsaida",
    "Thessalonica",
    "Nazareth",
    "Bethlehem",
    "Jerusalem",
    "Samaria",
    "Galilee",
    "Pharisees",
    "Sadducees",
    "Sanhedrin",
    "Tabernacle",
    "propitiation",
    "sanctification",
    "justification",
    "righteousness",
    "omnipotent",
    "omniscient",
    "omnipresent",
    "parousia",
    "koinonia",
    "expiation",
    "consecration",
    "restitution",
    "eschatology",
    "Hallelujah",
    "Canaanland",
    "Shiloh",
    "Oyedepo",
    "Oyakhilome",
    "Adeboye",
    "Enenche",
    "Kumuyi",
    "Olukoya"
]

// Explicit misheard phrase overrides that ASR produces consistently before metaphone check.
const PHONETIC_PHRASE_OVERRIDES: Array<{ pattern: RegExp; replacement: string }> = [
    { pattern: /\b(?:have a cook|half a cook|have a cup|ha back up|a back look)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b|\s*$)/gi, replacement: "Habakkuk" },
    { pattern: /\bhave a cook\b/gi, replacement: "Habakkuk" },
    { pattern: /\bhalf a cook\b/gi, replacement: "Habakkuk" },
    { pattern: /\b(?:col+o+s+i+o+n+s?|col+i+o+s+n+s?|colosians?|coal\s+oceans|call\s+oceans)\b/gi, replacement: "Colossians" },
    { pattern: /\b(?:fill up beans|filipinos|philippines)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Philippians" },
    { pattern: /\bfill up beans\b/gi, replacement: "Philippians" },
    { pattern: /\b(?:feel a man|phil a mon|file lemon|philomena)\b/gi, replacement: "Philemon" },
    { pattern: /\b(?:never can nezer|never could measure|neighbour had never)\b/gi, replacement: "Nebuchadnezzar" },
    { pattern: /\b(?:milk is a deck|mel keys a deck|melkizedek|melchisedec)\b/gi, replacement: "Melchizedek" },
    { pattern: /\b(?:zero babel|the rubble bell|zerubabel)\b/gi, replacement: "Zerubbabel" },
    { pattern: /\b(?:me feeble set|my fever set|mefiboset)\b/gi, replacement: "Mephibosheth" },
    { pattern: /\b(?:but follow me|bottle of mew)\b(?=\s+(?:was|called|said|the|disciple|apostle))/gi, replacement: "Bartholomew" },
    { pattern: /\b(?:get some money|guest ceremony|get germany)\b(?=\s*(?:garden|jesus|prayed|prayer|cup|crossed|mountain|mount))/gi, replacement: "Gethsemane" },
    { pattern: /\b(?:go gotta|goal getter)\b(?=\s*(?:calvary|cross|skull|crucif))/gi, replacement: "Golgotha" },
    { pattern: /\b(?:it's|its|is)\s+a\s+door(?:\s+(?:shutter|chatter))?\b(?=\s+(?:chapter|chap|ch\.?|traversal|\d+|one|two|three|four|five)\b)/gi, replacement: "Exodus" },
    { pattern: /\besther\s+(?:does|dons|shutters?)\b(?=\s+(?:chapter|chap|ch\.?|\d+|one|two|three|four|five)\b)/gi, replacement: "Exodus" },
    { pattern: /\b(?:exit us|exit this|extra dose|extradose|exodose|esodo|esodus|esoder|esodom|ethodo|estudosh|exodo|exode|exudos|exidus|exedus|exodos|axodus|extus)\b/gi, replacement: "Exodus" },
    { pattern: /\b(?:genesi|genese|jennessee|geny|jenesy)\b(?=\s+(?:chapter|chap|ch\.?|shapt|shop|shut|\d+|one|two|three|four|five)\b)/gi, replacement: "Genesis" },
    { pattern: /\b(?:levitico|levitique|leave it to us|live with us)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Leviticus" },
    { pattern: /\b(?:deuteronomio|ditoro mi|the toronomy|the turony|do the run on me|duty on me|new economy)\b(?=\s+(?:chapter|chap|ch\.?|shapt|shop|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Deuteronomy" },
    { pattern: /\bfirst\s+samaritan(?=\s+(?:chapter|chap|ch\.?|\d+|one|two|three|four|five)\b)/gi, replacement: "1 Samuel" },
    { pattern: /\bfirst\s+join(?=\s+(?:chapter|chap|ch\.?|\d+|one|two|three|four|five)\b)/gi, replacement: "1 John" },
    { pattern: /\b(?:isaia|isaias|isaie)\b/gi, replacement: "Isaiah" },
    { pattern: /\b(?:geremia|jeremias)\b/gi, replacement: "Jeremiah" },
    { pattern: /\b(?:ezechiele|ezequiel)\b/gi, replacement: "Ezekiel" },
    { pattern: /\b(?:salmo|salmos|psaume|psaumes)\b/gi, replacement: "Psalms" },
    { pattern: /\b(?:palms?|pal|salms?)\b(?=\s+(?:chapter|chap|ch\.?|\d+)\b)/gi, replacement: "Psalms" },
    { pattern: /\b(book\s+of\s+)(?:pal|palm|palms|salm|salms)\b/gi, replacement: "$1Psalms" },
    { pattern: /\b(?:proverbi|proverbios)\b/gi, replacement: "Proverbs" },
    { pattern: /\b(?:provides|proides|provabs)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|ver|ves|vs\.?|forver|for\s+ver|\d+)\b)/gi, replacement: "Proverbs" },
    { pattern: /\bforver\b(?=\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b)/gi, replacement: "four verse" },
    { pattern: /\b(?:ecclesiaste|eclesiastes|ecclesiastics|a crazy ashes|please ask these)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Ecclesiastes" },
    { pattern: /\b(?:steph and i|safe and higher)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Zephaniah" },
    { pattern: /\b(?:oh by day|over die)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Obadiah" },
    { pattern: /\b(?:ha guy|high guy|our guy)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Haggai" },
    { pattern: /\b(?:name him|nay home)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Nahum" },
    { pattern: /\b(?:second area)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Zechariah" },
    { pattern: /\b(?:matteo|mateo|matthieu)\b/gi, replacement: "Matthew" },
    { pattern: /\b(?:romani|romanos|romains)\b/gi, replacement: "Romans" },
    { pattern: /\b(?:corinzi|corintios|corinthiens)\b/gi, replacement: "Corinthians" },
    { pattern: /\b(?:galati|galatas|galates)\b/gi, replacement: "Galatians" },
    { pattern: /\b(?:efesini|efesios|ephesiens)\b/gi, replacement: "Ephesians" },
    { pattern: /\b(?:filippesi|filipenses|philippiens)\b/gi, replacement: "Philippians" },
    { pattern: /\b(?:colossesi|colosenses|colossiens)\b/gi, replacement: "Colossians" },
    { pattern: /\b(?:tessalonicesi|tesalonicenses|the salonians|the saloons|thessalonica)\b(?=\s+(?:chapter|chap|ch\.?|verse|verses|\d+|one|two|three|four|five)\b)/gi, replacement: "Thessalonians" },
    { pattern: /\b(?:ebrei|hebreos|hebreux)\b/gi, replacement: "Hebrews" },
    { pattern: /\b(?:apocalisse|apocalipsis)\b/gi, replacement: "Revelation" },
    // Exegetical & Ministry term repairs
    { pattern: /\bspirit of adaption\b/gi, replacement: "Spirit of adoption" },
    { pattern: /\bright justness\b/gi, replacement: "righteousness" },
    { pattern: /\bomni\s+potent\b/gi, replacement: "omnipotent" },
    { pattern: /\bper\s+russia\b(?=\s*(?:christ|coming|lord|greek|word))/gi, replacement: "parousia" },
    { pattern: /\b(?:preposition|proposition)\b(?=\s+(?:for our sins|for the sins|through faith|in his blood))/gi, replacement: "propitiation" },
    { pattern: /\benlarge my course\b/gi, replacement: "enlarge my coast" },
    { pattern: /\bhappen it\b(?=\s+(?:that|unto|to))/gi, replacement: "happeneth" },
    { pattern: /\brhapsody of reality\b/gi, replacement: "Rhapsody of Realities" },
    { pattern: /\bcanaan\s+land\b/gi, replacement: "Canaanland" },
    { pattern: /\bshilo\b/gi, replacement: "Shiloh" }
]

const SPOKEN_NUM_TOKEN_RE = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)"

const CANONICAL_BIBLE_BOOKS = [
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua", "Judges", "Ruth",
    "Samuel", "Kings", "Chronicles", "Ezra", "Nehemiah", "Esther", "Job", "Psalms", "Proverbs",
    "Ecclesiastes", "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel",
    "Amos", "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai",
    "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts", "Romans", "Corinthians",
    "Galatians", "Ephesians", "Philippians", "Colossians", "Thessalonians", "Timothy", "Titus",
    "Philemon", "Hebrews", "James", "Peter", "Jude", "Revelation"
]

const CANONICAL_BOOK_SET = new Set(CANONICAL_BIBLE_BOOKS.map((b) => b.toLowerCase()))

const BOOK_PHONETIC_ENTRIES: PhoneticGlossaryEntry[] = CANONICAL_BIBLE_BOOKS.map((canonical) => {
    const compact = canonical.toLowerCase().replace(/[^a-z]/g, "")
    const [primary, secondary] = doubleMetaphone(compact)
    return { canonical, compact, primary, secondary }
})

const NON_BOOK_BEFORE_CHAPTER = new Set([
    "this", "that", "these", "those", "next", "last", "previous", "final", "same", "first",
    "second", "third", "fourth", "zero", "one", "two", "three", "four", "five", "six", "seven",
    "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
    "eighty", "ninety", "hundred", "in", "of", "from", "the", "my", "our", "your",
    "his", "her", "their", "every", "each", "new", "old", "book", "read", "reading", "open",
    "turn", "see", "look", "gave", "give", "into", "onto", "about", "with", "and", "for",
    "then", "only", "whole", "entire", "another", "other", "which", "what", "when", "where",
    "say", "says", "said", "quote", "quotes", "quoted", "tell", "tells", "him", "them",
    "me", "us", "you", "word", "words", "passage", "scripture", "bible", "text", "go",
    "going", "back", "jump", "jumped", "move", "check", "find", "pull", "bring", "show",
    "much", "many", "more", "most", "make", "made", "may", "mike", "like", "faster", "fast",
    "foster", "worse", "west", "rest", "best", "test"
])

function phoneticTokensMatch(pA: string, sA: string, pB: string, sB: string): boolean {
    if (!pA || !pB) return false
    const listA = [pA, sA, pA.replace(/S$/, ""), sA.replace(/S$/, "")].filter(Boolean)
    const listB = [pB, sB, pB.replace(/S$/, ""), sB.replace(/S$/, "")].filter(Boolean)
    return listA.some((a) => listB.includes(a))
}

function matchBookInSlot(word: string): string | null {
    const rawCompact = word.toLowerCase().replace(/[^a-z]/g, "")
    if (bookSlotCache.has(rawCompact)) return bookSlotCache.get(rawCompact) ?? null
    const compact = rawCompact.replace(/([a-z])\1{2,}/g, "$1")
    const dedupCompact = compact.replace(/([a-z])\1+/g, "$1")
    if (compact.length < 3 || CANONICAL_BOOK_SET.has(compact) || NON_BOOK_BEFORE_CHAPTER.has(compact) || COMMON_NON_THEOLOGICAL_WORDS.has(compact)) {
        setBoundedCache(bookSlotCache, rawCompact, null)
        return null
    }

    const [p, s] = doubleMetaphone(compact)
    const [dp, ds] = doubleMetaphone(dedupCompact)
    let best: PhoneticGlossaryEntry | null = null
    let bestScore = 0

    for (const entry of BOOK_PHONETIC_ENTRIES) {
        const entryDedup = entry.compact.replace(/([a-z])\1+/g, "$1")
        if (Math.abs(entryDedup.length - dedupCompact.length) > 4) continue
        const phoneMatch =
            phoneticTokensMatch(p, s, entry.primary, entry.secondary) || phoneticTokensMatch(dp, ds, entry.primary, entry.secondary)
        const ratio = Math.max(levenshteinRatio(compact, entry.compact), levenshteinRatio(dedupCompact, entryDedup))
        const minThreshold = phoneMatch ? 0.5 : 0.65
        if (ratio >= minThreshold) {
            const score = ratio + (phoneMatch ? 0.15 : 0)
            if (score > bestScore) {
                bestScore = score
                best = entry
            }
        }
    }

    const res = best ? best.canonical : null
    setBoundedCache(bookSlotCache, rawCompact, res)
    return res
}

const BOOK_NAMES_CAPTURE = CANONICAL_BIBLE_BOOKS.join("|")

const SPOKEN_UNIT_MAP: Array<{ aliases: string[]; word: string; aliasMeta: Array<{ alias: string; p: string; s: string }> }> = [
    { aliases: ["one", "wan", "won"], word: "one" },
    { aliases: ["two", "tu", "too", "tatto", "tattoo"], word: "two" },
    { aliases: ["three", "tri", "tree", "tery", "tiri", "thre"], word: "three" },
    { aliases: ["four", "for", "fo", "forr"], word: "four" },
    { aliases: ["five", "faiv", "fiv"], word: "five" },
    { aliases: ["six", "siks", "sics"], word: "six" },
    { aliases: ["seven", "sevn", "seben"], word: "seven" },
    { aliases: ["eight", "eit", "ate"], word: "eight" },
    { aliases: ["nine", "nain", "nin"], word: "nine" },
    { aliases: ["ten", "tan"], word: "ten" },
    { aliases: ["eleven", "elevn"], word: "eleven" },
    { aliases: ["twelve", "twelv"], word: "twelve" }
].map((u) => ({
    ...u,
    aliasMeta: u.aliases.map((alias) => {
        const [p, s] = doubleMetaphone(alias)
        return { alias, p, s }
    })
}))
const SPOKEN_UNIT_EXACT = new Map<string, string>()
for (const u of SPOKEN_UNIT_MAP) {
    for (const a of u.aliases) SPOKEN_UNIT_EXACT.set(a, u.word)
}
const CHAPTER_PHONETIC_STEMS = ["chapter", "shapt", "shapter", "chapt", "shout", "shopter", "shatter"].map((stem) => {
    const [p, s] = doubleMetaphone(stem)
    return { stem, p, s }
})
const VERSE_PHONETIC_STEMS = ["verse", "vest", "vers", "vast", "fest", "furs", "ves"].map((stem) => {
    const [p, s] = doubleMetaphone(stem)
    return { stem, p, s }
})

const MAX_PHONETIC_CACHE = 2000
const fusedTokenCache = new Map<string, string | null>()
const bookSlotCache = new Map<string, string | null>()
const glossaryMatchCache = new Map<string, PhoneticGlossaryEntry | null>()

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V) {
    if (cache.size >= MAX_PHONETIC_CACHE) {
        const firstKey = cache.keys().next().value
        if (firstKey !== undefined) cache.delete(firstKey)
    }
    cache.set(key, value)
}

function matchSpokenNumberStem(part: string): { word: string; score: number } | null {
    const clean = part.toLowerCase().replace(/[^a-z]/g, "")
    if (clean.length < 2 || clean.length > 8) return null
    const exact = SPOKEN_UNIT_EXACT.get(clean)
    if (exact) return { word: exact, score: 1.5 }
    const [p, s] = doubleMetaphone(clean)
    let best: { word: string; score: number } | null = null
    for (const unit of SPOKEN_UNIT_MAP) {
        for (const { alias, p: ap, s: as } of unit.aliasMeta) {
            if (Math.abs(alias.length - clean.length) > 2) continue
            const phone = Boolean(p && ap && (p === ap || (s && s === ap) || (as && (p === as || s === as))))
            if (!phone) continue
            const ratio = levenshteinRatio(clean, alias)
            if (ratio >= 0.62 && (!best || ratio > best.score)) {
                best = { word: unit.word, score: ratio }
            }
        }
    }
    return best
}

function isPhoneticCueStem(part: string, kind: "chapter" | "verse"): boolean {
    const clean = part.toLowerCase().replace(/[^a-z]/g, "")
    if (clean.length < 3 || clean.length > 9) return false
    const stems = kind === "chapter" ? CHAPTER_PHONETIC_STEMS : VERSE_PHONETIC_STEMS
    let phonePair: [string, string] | null = null
    for (const { stem, p: sp, s: ss } of stems) {
        if (clean === stem) return true
        if (Math.abs(clean.length - stem.length) > 3) continue
        const ratio = levenshteinRatio(clean, stem)
        if (ratio >= (kind === "chapter" ? 0.66 : 0.68)) return true
        if (ratio >= 0.56) {
            if (!phonePair) phonePair = doubleMetaphone(clean)
            const [p, s] = phonePair
            if (p && sp && (p === sp || (s && s === sp) || (ss && (p === ss || s === ss)))) return true
        }
    }
    return false
}

/**
 * Generalized algorithmic splitter for fused accented ASR tokens like "shaptawan", "chaptatu", "vestery", "fastri"
 * when appearing in a scripture-reference neighborhood.
 */
function decomposeFusedRefToken(word: string): string | null {
    const lower = word.toLowerCase().replace(/[^a-z]/g, "")
    if (lower.length < 6 || lower.length > 16) return null
    if (fusedTokenCache.has(lower)) return fusedTokenCache.get(lower) ?? null
    if (CANONICAL_BOOK_SET.has(lower) || COMMON_NON_THEOLOGICAL_WORDS.has(lower)) {
        setBoundedCache(fusedTokenCache, lower, null)
        return null
    }
    if (/(?:tion|ment|ness|able|ible|ship|hood|less|ical|eous|ious|ance|ence|ator|ings?|er|ers|est|ed|es|ly)$/.test(lower)) {
        setBoundedCache(fusedTokenCache, lower, null)
        return null
    }

    // If the whole unsplit token already matches "chapter" or "verse" ("shapter", "shopter", "charter"), never split its ending into a number
    if (isPhoneticCueStem(lower, "chapter")) {
        setBoundedCache(fusedTokenCache, lower, "chapter")
        return "chapter"
    }
    if (isPhoneticCueStem(lower, "verse")) {
        setBoundedCache(fusedTokenCache, lower, "verse")
        return "verse"
    }

    let bestCandidate: { result: string; score: number } | null = null
    for (let split = 3; split <= lower.length - 2; split++) {
        const left = lower.slice(0, split)
        const right = lower.slice(split)
        const numMatch = matchSpokenNumberStem(right)
        if (!numMatch) continue

        if (left.length >= 4 && isPhoneticCueStem(left, "chapter")) {
            const score = numMatch.score + (left.length >= 5 ? 0.2 : 0)
            if (!bestCandidate || score > bestCandidate.score) {
                bestCandidate = { result: `chapter ${numMatch.word}`, score }
            }
        }
        if (isPhoneticCueStem(left, "verse")) {
            const score = numMatch.score + (left.length >= 4 ? 0.2 : 0)
            if (!bestCandidate || score > bestCandidate.score) {
                bestCandidate = { result: `verse ${numMatch.word}`, score }
            }
        }
    }
    const res = bestCandidate?.result || null
    setBoundedCache(fusedTokenCache, lower, res)
    return res
}

const HAS_SCRIPTURE_CONTEXT_RE = new RegExp(`\\b(?:${BOOK_NAMES_CAPTURE}|chapter|verse|verses|shapt|chapt|vest|${SPOKEN_NUM_TOKEN_RE})\\b`, "i")
const MISHEARD_CHAPTER_RE = new RegExp(`\\b(?:shutter|chatter|chapper|chapta|chaper|chapt|shouta|shouter|shopter|shapter)\\b(?=\\s+(?:${SPOKEN_NUM_TOKEN_RE}|verse|traversal|versal))`, "gi")
const POST_BOOK_CHAPTER_RE = new RegExp(`(\\b(?:${BOOK_NAMES_CAPTURE})\\s+)([A-Za-z]{3,10})(?=\\s+${SPOKEN_NUM_TOKEN_RE}(?:\\s+(?:verse|verses|ver|ves|vs\\.?|is|to|and|${SPOKEN_NUM_TOKEN_RE})|\\s*$))`, "gi")
const AFTER_VERSE_CUE_RE = new RegExp(`^\\s+${SPOKEN_NUM_TOKEN_RE}\\s+(?:verse|verses|ver|ves|vs\\.?|v\\.?)\\b`, "i")
const TRAVERSAL_RE = new RegExp(`(\\b(?:chapter|${BOOK_NAMES_CAPTURE})\\s+)traversal\\b`, "gi")
const MISHEARD_VERSE_RE = new RegExp(`(\\b(?:${BOOK_NAMES_CAPTURE})(?:\\s+chapter)?\\s+${SPOKEN_NUM_TOKEN_RE}\\s+)(?:first|versal|worst|worse|voice|worth|is|was|as|his|us|its|vest|vast|burs|perse)(?=\\s+${SPOKEN_NUM_TOKEN_RE}\\b)`, "gi")
const VERSE_12_RE = new RegExp(`(\\b(?:${BOOK_NAMES_CAPTURE})(?:\\s+chapter)?\\s+${SPOKEN_NUM_TOKEN_RE}\\s+)(?:his\\s+mind\\s+to\\s+them|verse\\s+(?:to\\s+them|too?\\s+well))\\b`, "gi")
const PRE_SLOT_BOOK_RE = new RegExp(`\\b([A-Za-z]{3,18})\\b(?=\\s+(?:chapter|ch\\.?)\\s+${SPOKEN_NUM_TOKEN_RE}\\b|\\s+${SPOKEN_NUM_TOKEN_RE}\\s+(?:verse|verses|ver|ves|vs\\.?|v\\.?|and)(?:\\s+[A-Za-z]{1,2})?\\s+${SPOKEN_NUM_TOKEN_RE}\\b|\\s+(?:verse|verses|ver|ves|vs\\.?|v\\.?)\\s+${SPOKEN_NUM_TOKEN_RE}\\b)`, "gi")
const STRAY_AND_CTC_RE = new RegExp(`(\\b(?:${BOOK_NAMES_CAPTURE})\\s+${SPOKEN_NUM_TOKEN_RE}\\s+)and\\s+[A-Za-z]{1,2}(?=\\s+${SPOKEN_NUM_TOKEN_RE}\\b)`, "gi")

function correctScriptureSlotPhrases(text: string): string {
    let out = text

    // 0. Algorithmic decomposition of fused accented "chapter+<num>" / "verse+<num>" tokens when near a book or number cue
    if (HAS_SCRIPTURE_CONTEXT_RE.test(out)) {
        out = out.replace(/\b([A-Za-z]{6,16})\b/g, (full, word) => decomposeFusedRefToken(word) || full)
    }

    // 1. Misheard "chapter" right before a number or verse/traversal cue
    out = out.replace(MISHEARD_CHAPTER_RE, "chapter")

    // 1b. Generalized post-book chapter slot grammar ("John shouta 5...", "Luke chat 9...", "Exodus after 1 verse 2")
    out = out.replace(
        POST_BOOK_CHAPTER_RE,
        (full, bookPrefix, midWord, offset, whole) => {
            const low = midWord.toLowerCase()
            if (low === "chapter" || low === "verse" || low === "and" || low === "to" || low === "or") return full
            if (isPhoneticCueStem(low, "chapter") || alignChapterKeyword(low)) return `${bookPrefix}chapter`
            // "Exodus after 1 ves to" -> ASR hears unstressed "chapter" as "after" strictly when followed by number + verse cue
            if (low === "after") {
                const afterMid = whole.slice(offset + full.length)
                if (AFTER_VERSE_CUE_RE.test(afterMid)) {
                    return `${bookPrefix}chapter`
                }
            }
            return full
        }
    )

    // 2. Misheard "3 verse 4" -> "traversal" right after chapter or a Bible book
    out = out.replace(TRAVERSAL_RE, "$13 verse 4")

    // 3. Misheard "verse" ("first"/"versal"/"worst"/"voice"/"is"/"was"/"as"/"us") strictly between a book+chapter and a verse number
    out = out.replace(MISHEARD_VERSE_RE, "$1verse")

    // 4. Context-locked mishearing for "verse 12" ("his mind to them" / "verse to them" / "verse too well") immediately after Book + Chapter
    out = out.replace(VERSE_12_RE, "$1verse 12")

    // 5. Phonetic 66-book slot resolver directly preceding "chapter <num>", "<num> verse/and <num>", or "verse <num>"
    out = out.replace(
        PRE_SLOT_BOOK_RE,
        (full, candidate) => {
            const low = candidate.toLowerCase()
            if (NON_BOOK_BEFORE_CHAPTER.has(low) || CANONICAL_BOOK_SET.has(low)) return full
            const direct = matchBookInSlot(candidate)
            if (direct) return direct
            const aligned = alignBookCandidate(candidate, 0.7)
            if (aligned && (aligned.score >= 0.73 || !aligned.runnerUp || aligned.score - aligned.runnerUp.score >= 0.08)) {
                return aligned.book
            }
            return full
        }
    )

    // 5b. Collapse stray 1-2 letter CTC fragments between chapter & verse after a canonical book ("Colossians one and se nine" -> "Colossians one verse nine")
    out = out.replace(STRAY_AND_CTC_RE, "$1verse")

    out = repairAccentedBookAndVerseSlots(out)

    return out
}

const GLOSSARY_ENTRIES: Array<PhoneticGlossaryEntry & { dedup: string }> = THEOLOGICAL_GLOSSARY.map((canonical) => {
    const compact = canonical.toLowerCase().replace(/[^a-z]/g, "")
    const [primary, secondary] = doubleMetaphone(compact)
    return { canonical, compact, dedup: compact.replace(/([a-z])\1+/g, "$1"), primary, secondary }
})

const GLOSSARY_BY_PHONE = new Map<string, Array<PhoneticGlossaryEntry & { dedup: string }>>()
for (const entry of GLOSSARY_ENTRIES) {
    const keys = new Set([entry.primary, entry.secondary, entry.primary.replace(/S$/, ""), entry.secondary.replace(/S$/, "")].filter(Boolean))
    for (const k of keys) {
        const list = GLOSSARY_BY_PHONE.get(k)
        if (list) list.push(entry)
        else GLOSSARY_BY_PHONE.set(k, [entry])
    }
}

const COMMON_NON_THEOLOGICAL_WORDS = new Set([
    "about",
    "above",
    "after",
    "again",
    "against",
    "almost",
    "alone",
    "already",
    "always",
    "among",
    "another",
    "anything",
    "because",
    "before",
    "believe",
    "between",
    "blessing",
    "brother",
    "brought",
    "calling",
    "cannot",
    "chapter",
    "children",
    "church",
    "coming",
    "command",
    "continue",
    "cooking",
    "creation",
    "delivered",
    "different",
    "everything",
    "example",
    "family",
    "father",
    "fellow",
    "following",
    "forever",
    "forgive",
    "friend",
    "general",
    "giving",
    "glory",
    "gospel",
    "grace",
    "great",
    "ground",
    "happened",
    "having",
    "healing",
    "heart",
    "heaven",
    "himself",
    "holy",
    "however",
    "hundred",
    "important",
    "instead",
    "jesus",
    "justice",
    "kingdom",
    "knowing",
    "listen",
    "little",
    "living",
    "looking",
    "loving",
    "making",
    "matter",
    "meaning",
    "measure",
    "mercy",
    "message",
    "morning",
    "mother",
    "nation",
    "nothing",
    "number",
    "offering",
    "opening",
    "people",
    "perfect",
    "perhaps",
    "person",
    "picture",
    "please",
    "prayer",
    "present",
    "problem",
    "promise",
    "prophet",
    "purpose",
    "question",
    "reading",
    "reason",
    "receive",
    "remember",
    "repeat",
    "respect",
    "return",
    "scripture",
    "second",
    "service",
    "several",
    "should",
    "showing",
    "simple",
    "single",
    "someone",
    "something",
    "special",
    "spirit",
    "spoken",
    "standing",
    "started",
    "strong",
    "talking",
    "teacher",
    "telling",
    "temple",
    "thanks",
    "things",
    "thinking",
    "though",
    "thought",
    "through",
    "together",
    "tonight",
    "turning",
    "understand",
    "walking",
    "wanted",
    "without",
    "witness",
    "working",
    "worship",
    "writing"
])

function levenshteinRatio(a: string, b: string): number {
    if (a === b) return 1
    if (!a.length || !b.length) return 0
    const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
    for (let i = 0; i <= a.length; i++) dp[i][0] = i
    for (let j = 0; j <= b.length; j++) dp[0][j] = j
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
        }
    }
    const maxLen = Math.max(a.length, b.length)
    return 1 - dp[a.length][b.length] / maxLen
}

function findGlossaryMatch(candidateCompact: string, minRatio: number): PhoneticGlossaryEntry | null {
    if (candidateCompact.length < 6) return null
    const cacheKey = `${minRatio}:${candidateCompact}`
    if (glossaryMatchCache.has(cacheKey)) return glossaryMatchCache.get(cacheKey) ?? null

    const compact = candidateCompact.replace(/([a-z])\1{2,}/g, "$1")
    const dedupCompact = compact.replace(/([a-z])\1+/g, "$1")
    if (dedupCompact.length < 6) {
        setBoundedCache(glossaryMatchCache, cacheKey, null)
        return null
    }
    const [p, s] = doubleMetaphone(compact)
    const [dp, ds] = doubleMetaphone(dedupCompact)
    if (!p && !dp) {
        setBoundedCache(glossaryMatchCache, cacheKey, null)
        return null
    }

    const lookupKeys = new Set([p, s, dp, ds, p.replace(/S$/, ""), s.replace(/S$/, ""), dp.replace(/S$/, ""), ds.replace(/S$/, "")].filter(Boolean))
    let best: PhoneticGlossaryEntry | null = null
    let bestScore = 0
    const seen = new Set<PhoneticGlossaryEntry>()

    for (const key of lookupKeys) {
        const bucket = GLOSSARY_BY_PHONE.get(key)
        if (!bucket) continue
        for (const entry of bucket) {
            if (seen.has(entry)) continue
            seen.add(entry)
            if (Math.abs(entry.dedup.length - dedupCompact.length) > 4) continue

            const ratio = Math.max(levenshteinRatio(compact, entry.compact), levenshteinRatio(dedupCompact, entry.dedup))
            if (ratio >= minRatio && ratio > bestScore) {
                bestScore = ratio
                best = entry
            }
        }
    }

    setBoundedCache(glossaryMatchCache, cacheKey, best)
    return best
}

/**
 * Correct phonetically distorted Biblical names and theological terms using
 * targeted ASR phrase overrides + Double Metaphone key matching.
 */
export function correctTheologicalTerms(text: string): string {
    if (!text) return text

    let updated = text
    for (const { pattern, replacement } of PHONETIC_PHRASE_OVERRIDES) {
        updated = updated.replace(pattern, replacement)
    }

    updated = correctScriptureSlotPhrases(updated)

    // Tokenize keeping trailing punctuation on each token
    const tokens = updated.split(/(\s+)/)
    const wordPositions: number[] = []
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] && !/^\s+$/.test(tokens[i])) wordPositions.push(i)
    }

    const extractAlpha = (tok: string) => {
        const match = tok.match(/^([^A-Za-z]*)([A-Za-z'’-]+)([^A-Za-z]*)$/)
        if (!match) return null
        return { prefix: match[1], word: match[2], suffix: match[3] }
    }

    for (let wi = 0; wi < wordPositions.length; wi++) {
        const idx0 = wordPositions[wi]
        const parsed0 = extractAlpha(tokens[idx0])
        if (!parsed0) continue

        // 1. Check 2- or 3-word phonetic split ("ephesus ions" -> "Ephesians", "phil a mon" -> "Philemon")
        let replacedMulti = false
        for (const span of [3, 2]) {
            if (wi + span - 1 >= wordPositions.length) continue
            const parts: Array<{ prefix: string; word: string; suffix: string }> = []
            let validSpan = true
            for (let k = 0; k < span; k++) {
                const p = extractAlpha(tokens[wordPositions[wi + k]])
                if (!p || COMMON_NON_THEOLOGICAL_WORDS.has(p.word.toLowerCase())) {
                    validSpan = false
                    break
                }
                parts.push(p)
            }
            if (!validSpan) continue

            // Avoid fusing tokens across sentence boundaries
            const hasInternalPunct = parts.slice(0, -1).some((p) => /[.!?;:]/.test(p.suffix))
            if (hasInternalPunct) continue

            const combined = parts.map((p) => p.word.toLowerCase().replace(/[^a-z]/g, "")).join("")
            const hit = findGlossaryMatch(combined, 0.56)
            if (hit) {
                const firstPrefix = parts[0].prefix
                const lastSuffix = parts[parts.length - 1].suffix
                tokens[idx0] = `${firstPrefix}${hit.canonical}${lastSuffix}`
                for (let k = 1; k < span; k++) {
                    const pos = wordPositions[wi + k]
                    tokens[pos] = ""
                    if (pos - 1 >= 0 && /^\s+$/.test(tokens[pos - 1])) tokens[pos - 1] = ""
                }
                wi += span - 1
                replacedMulti = true
                break
            }
        }
        if (replacedMulti) continue

        // 2. Single-word phonetic correction ("habakuk", "colosians", "collosions", "nebuchadnezzar")
        const lower = parsed0.word.toLowerCase().replace(/[^a-z]/g, "")
        if (COMMON_NON_THEOLOGICAL_WORDS.has(lower)) continue
        const singleHit = findGlossaryMatch(lower, lower.length >= 9 ? 0.68 : 0.72)
        if (singleHit && singleHit.canonical !== parsed0.word) {
            tokens[idx0] = `${parsed0.prefix}${singleHit.canonical}${parsed0.suffix}`
        }
    }

    return tokens.join("")
}

const OSIS_TO_BOOK_CANDIDATES: Record<string, string[]> = {
    Gen: ["Genesis"],
    Exod: ["Exodus"],
    Lev: ["Leviticus"],
    Num: ["Numbers"],
    Deut: ["Deuteronomy"],
    Josh: ["Joshua"],
    Judg: ["Judges"],
    Ruth: ["Ruth"],
    "1Sam": ["1 Samuel"],
    "2Sam": ["2 Samuel"],
    "1Kgs": ["1 Kings"],
    "2Kgs": ["2 Kings"],
    "1Chr": ["1 Chronicles"],
    "2Chr": ["2 Chronicles"],
    Ezra: ["Ezra"],
    Neh: ["Nehemiah"],
    Esth: ["Esther"],
    Job: ["Job"],
    Ps: ["Psalms", "Psalm"],
    Prov: ["Proverbs"],
    Eccl: ["Ecclesiastes"],
    Song: ["Song of Solomon", "Song of Songs"],
    Isa: ["Isaiah"],
    Jer: ["Jeremiah"],
    Lam: ["Lamentations"],
    Ezek: ["Ezekiel"],
    Dan: ["Daniel"],
    Hos: ["Hosea"],
    Joel: ["Joel"],
    Amos: ["Amos"],
    Obad: ["Obadiah"],
    Jonah: ["Jonah"],
    Mic: ["Micah"],
    Nah: ["Nahum"],
    Hab: ["Habakkuk"],
    Zeph: ["Zephaniah"],
    Hag: ["Haggai"],
    Zech: ["Zechariah"],
    Mal: ["Malachi"],
    Matt: ["Matthew"],
    Mark: ["Mark"],
    Luke: ["Luke"],
    John: ["John"],
    Acts: ["Acts"],
    Rom: ["Romans"],
    "1Cor": ["1 Corinthians"],
    "2Cor": ["2 Corinthians"],
    Gal: ["Galatians"],
    Eph: ["Ephesians"],
    Phil: ["Philippians"],
    Col: ["Colossians"],
    "1Thess": ["1 Thessalonians"],
    "2Thess": ["2 Thessalonians"],
    "1Tim": ["1 Timothy"],
    "2Tim": ["2 Timothy"],
    Titus: ["Titus"],
    Phlm: ["Philemon"],
    Heb: ["Hebrews"],
    Jas: ["James"],
    "1Pet": ["1 Peter"],
    "2Pet": ["2 Peter"],
    "1John": ["1 John"],
    "2John": ["2 John"],
    "3John": ["3 John"],
    Jude: ["Jude"],
    Rev: ["Revelation", "Revelations"]
}

const FULL_CANONICAL_BOOK_NAMES = Array.from(new Set(Object.values(OSIS_TO_BOOK_CANDIDATES).flat()))
    .sort((a, b) => b.length - a.length)
    .map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"))
const CONTAINS_CANONICAL_BOOK_RE = new RegExp(`\\b(?:${FULL_CANONICAL_BOOK_NAMES.join("|")})\\b`, "i")

function isValidSpokenBcvSlice(rawSlice: string): boolean {
    if (CONTAINS_CANONICAL_BOOK_RE.test(rawSlice)) return true
    // Allow written abbreviations only when explicitly punctuated as a citation (e.g. "Isa. 46:9")
    return /^[1-3]?\s*[A-Za-z]{2,5}\.\s*\d+:\d+/.test(rawSlice.trim())
}

const AMBIGUOUS_EVERYDAY_BOOKS = /\b(mark|job|acts|ruth|judge|judges|numbers|proverbs|songs?|kings)\b/i
const EXPLICIT_REF_MARKERS = /(:|\bch(?:apter)?\.?\b|\bv(?:erse|erses)?\.?\b|\d+\s*[-–—]\s*\d+)/i
const SERMON_SCRIPTURE_CUES = /\b(read|reading|turn|open|look|scripture|scriptures|bible|verse|verses|chapter|book of|gospel|epistle|letter|psalm|text|passage|found in|quoted in)\b/i

let sharedParser: bcv_parser | null = null

function getBcvParser(): bcv_parser {
    if (!sharedParser) {
        const parser = new bcv_parser(enLang as unknown as ConstructorParameters<typeof bcv_parser>[0])
        parser.set_options({
            osis_compaction_strategy: "bcv",
            book_alone_strategy: "ignore",
            testaments: "on",
            consecutive_combination_strategy: "separate",
            sequence_combination_strategy: "separate"
        })
        sharedParser = parser
    }
    return sharedParser
}

function resolveBookInCache(osisBook: string, cacheData: BibleCacheData, chapter: number, verse = 1): { bookName: string; verseCount: number; healed?: boolean } | null {
    const candidates = OSIS_TO_BOOK_CANDIDATES[osisBook] || [osisBook]
    for (const candidate of candidates) {
        const chapterData = cacheData.referenceIndex.get(`${candidate.toLowerCase()} ${chapter}`)
        if (chapterData && verse >= 1 && verse <= chapterData.verseCount) {
            return { bookName: chapterData.bookName, verseCount: chapterData.verseCount }
        }
        const healed = resolveCanonicalBoundsCollision(candidate, chapter, verse, cacheData)
        if (healed) {
            return { bookName: healed.bookName, verseCount: healed.verseCount, healed: true }
        }
    }
    return null
}

/**
 * Parses complex English Bible references (multi-word books like Song of Solomon,
 * single-chapter books like Jude 24 & Philemon 6, verse ranges, and reversed phrasing)
 * while guarding against common false positives ("mark 2", "job 1", "acts 3").
 */
export function parseEnglishBcvReferences(text: string, cacheData: BibleCacheData): BcvParsedMatch[] {
    if (!text) return []

    const normalizedReversed = text.replace(
        /\b(?:the\s+)?(?:verse|verses|v\.?)\s*(\d+)(?:\s*[-–—]\s*(\d+))?\s+(?:from|of|in)\s+(?:the\s+book\s+of\s+)?([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)(?:\s+chapter)?\s+(\d+)\b/gi,
        (_, v1, v2, book, chap) => (v2 ? `${book.trim()} ${chap}:${v1}-${v2}` : `${book.trim()} ${chap}:${v1}`)
    )

    const parser = getBcvParser()
    parser.parse(normalizedReversed)
    const entities = parser.osis_and_indices()
    if (!entities?.length) return []

    const results: BcvParsedMatch[] = []

    for (const entity of entities) {
        const [startIdx, endIdx] = entity.indices
        const rawSlice = normalizedReversed.slice(startIdx, endIdx)
        if (!isValidSpokenBcvSlice(rawSlice)) continue

        // Guard ambiguous everyday English words when spoken without explicit scripture markers or sermon cues.
        if (AMBIGUOUS_EVERYDAY_BOOKS.test(rawSlice) && !EXPLICIT_REF_MARKERS.test(rawSlice)) {
            const contextWindow = normalizedReversed.slice(Math.max(0, startIdx - 60), Math.min(normalizedReversed.length, endIdx + 30))
            if (!SERMON_SCRIPTURE_CUES.test(contextWindow)) continue
        }

        // Handle ranges like "John.3.16-John.3.18" or single refs like "Jude.1.24"
        const segments = entity.osis.split(",")[0]?.split("-") || []
        const startParts = segments[0]?.split(".")
        if (!startParts || startParts.length < 2) continue

        const osisBook = startParts[0]
        const chapter = parseInt(startParts[1], 10)
        const startVerse = startParts[2] ? parseInt(startParts[2], 10) : 1
        if (Number.isNaN(chapter) || Number.isNaN(startVerse)) continue

        const cachedBook = resolveBookInCache(osisBook, cacheData, chapter, startVerse)
        if (!cachedBook) continue
        if (startVerse < 1 || startVerse > cachedBook.verseCount) continue

        let endVerse: number | undefined
        if (segments[1]) {
            const endParts = segments[1].split(".")
            if (endParts[0] === osisBook && parseInt(endParts[1], 10) === chapter && endParts[2]) {
                const parsedEnd = parseInt(endParts[2], 10)
                if (!Number.isNaN(parsedEnd) && parsedEnd > startVerse && parsedEnd <= cachedBook.verseCount) {
                    endVerse = parsedEnd
                }
            }
        }

        // If BCV expanded a whole chapter ("Mark 2" -> "Mark.2.1-Mark.2.28"), treat it as chapter-only ref ("Mark 2:1").
        const isWholeChapter = startVerse === 1 && endVerse === cachedBook.verseCount && !/:|verse|\b1\s*[-–—]\s*\d+/i.test(rawSlice)
        if (isWholeChapter) {
            const priorBeforeBook = normalizedReversed.slice(Math.max(0, startIdx - 60), startIdx)
            const hasExplicitChapterCue = /\bch(?:apter)?\.?\b/i.test(rawSlice) || SERMON_SCRIPTURE_CUES.test(priorBeforeBook)
            results.push({
                bookName: cachedBook.bookName,
                chapter,
                verse: 1,
                ref: `${cachedBook.bookName} ${chapter}:1`,
                confidence: hasExplicitChapterCue ? 96 : 86,
                startIndex: startIdx,
                endIndex: endIdx
            })
            continue
        }

        const ref = endVerse ? `${cachedBook.bookName} ${chapter}:${startVerse}-${endVerse}` : `${cachedBook.bookName} ${chapter}:${startVerse}`
        results.push({
            bookName: cachedBook.bookName,
            chapter,
            verse: startVerse,
            endVerse,
            ref,
            confidence: 98,
            startIndex: startIdx,
            endIndex: endIdx
        })
    }

    return results
}

/**
 * Extracts canonical Bible citations (e.g., "Philippians 4:6") from prose without requiring a loaded Bible cache.
 */
export function extractScriptureCitations(text: string): string[] {
    if (!text) return []

    const parser = getBcvParser()
    parser.parse(text)
    const entities = parser.osis_and_indices()
    if (!entities?.length) return []

    const refs: string[] = []
    for (const entity of entities) {
        const [startIdx, endIdx] = entity.indices
        const rawSlice = text.slice(startIdx, endIdx)
        if (!isValidSpokenBcvSlice(rawSlice)) continue
        if (AMBIGUOUS_EVERYDAY_BOOKS.test(rawSlice) && !EXPLICIT_REF_MARKERS.test(rawSlice)) {
            const contextWindow = text.slice(Math.max(0, startIdx - 60), Math.min(text.length, endIdx + 30))
            if (!SERMON_SCRIPTURE_CUES.test(contextWindow)) continue
        }

        const segments = entity.osis.split(",")[0]?.split("-") || []
        const startParts = segments[0]?.split(".")
        if (!startParts || startParts.length < 3) continue

        const osisBook = startParts[0]
        const chapter = parseInt(startParts[1], 10)
        const startVerse = parseInt(startParts[2], 10)
        if (Number.isNaN(chapter) || Number.isNaN(startVerse)) continue

        const bookName = OSIS_TO_BOOK_CANDIDATES[osisBook]?.[0] || osisBook
        let endVerse: number | undefined
        if (segments[1]) {
            const endParts = segments[1].split(".")
            if (endParts[0] === osisBook && parseInt(endParts[1], 10) === chapter && endParts[2]) {
                const parsedEnd = parseInt(endParts[2], 10)
                if (!Number.isNaN(parsedEnd) && parsedEnd > startVerse) endVerse = parsedEnd
            }
        }

        const label = endVerse ? `${bookName} ${chapter}:${startVerse}-${endVerse}` : `${bookName} ${chapter}:${startVerse}`
        if (!refs.includes(label)) refs.push(label)
    }

    return refs
}

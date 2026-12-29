/**
 * Accent-Aware G2P + Articulatory Phoneme Sequence Aligner
 *
 * Uses lazy-loaded `cmu-pronouncing-dictionary` (ISC) + static 66-book ARPAbet
 * table + pure-JS OOV English letter-to-sound rules + PanPhon-style articulatory
 * feature distances with cross-accent confusion discounts (V<->B/W/F, TH<->T/S,
 * DH<->D/Z, ER<->EH/IH/AH, OW<->UW, coda consonant deletion).
 *
 * Strictly structurally gated: never aligns bare stopwords or arbitrary prose.
 */

import { CANONICAL_BOOKS_66 } from "./churchLexicon"
import { normalizeBookName } from "./referenceDictionary"

// Static canonical ARPAbet pronunciations for the 66 books (+ Psalm) so alignment works synchronously on cold start
const BOOK_ARPABET: Record<string, string[]> = {
    Genesis: ["JH", "EH1", "N", "AH0", "S", "AH0", "S"],
    Exodus: ["EH1", "K", "S", "AH0", "D", "AH0", "S"],
    Leviticus: ["L", "AH0", "V", "IH1", "T", "IH0", "K", "AH0", "S"],
    Numbers: ["N", "AH1", "M", "B", "ER0", "Z"],
    Deuteronomy: ["D", "UW2", "T", "ER0", "AA1", "N", "AH0", "M", "IY0"],
    Joshua: ["JH", "AA1", "SH", "AH0", "W", "AH0"],
    Judges: ["JH", "AH1", "JH", "AH0", "Z"],
    Ruth: ["R", "UW1", "TH"],
    Samuel: ["S", "AE1", "M", "Y", "UW0", "AH0", "L"],
    Kings: ["K", "IH1", "NG", "Z"],
    Chronicles: ["K", "R", "AA1", "N", "IH0", "K", "AH0", "L", "Z"],
    Ezra: ["EH1", "Z", "R", "AH0"],
    Nehemiah: ["N", "IY2", "AH0", "M", "AY1", "AH0"],
    Esther: ["EH1", "S", "T", "ER0"],
    Job: ["JH", "OW1", "B"],
    Psalms: ["S", "AA1", "M", "Z"],
    Psalm: ["S", "AA1", "M"],
    Proverbs: ["P", "R", "AA1", "V", "ER0", "B", "Z"],
    Ecclesiastes: ["IH0", "K", "L", "IY2", "Z", "IY0", "AE1", "S", "T", "IY0", "Z"],
    "Song of Solomon": ["S", "AO1", "NG", "AH0", "V", "S", "AA1", "L", "AH0", "M", "AH0", "N"],
    Isaiah: ["AY2", "Z", "EY1", "AH0"],
    Jeremiah: ["JH", "EH2", "R", "AH0", "M", "AY1", "AH0"],
    Lamentations: ["L", "AE2", "M", "AH0", "N", "T", "EY1", "SH", "AH0", "N", "Z"],
    Ezekiel: ["IH0", "Z", "IY1", "K", "Y", "AH0", "L"],
    Daniel: ["D", "AE1", "N", "Y", "AH0", "L"],
    Hosea: ["HH", "OW0", "Z", "EY1", "AH0"],
    Joel: ["JH", "OW1", "AH0", "L"],
    Amos: ["EY1", "M", "AH0", "S"],
    Obadiah: ["OW2", "B", "AH0", "D", "AY1", "AH0"],
    Jonah: ["JH", "OW1", "N", "AH0"],
    Micah: ["M", "AY1", "K", "AH0"],
    Nahum: ["N", "EY1", "HH", "AH0", "M"],
    Habakkuk: ["HH", "AH0", "B", "AE1", "K", "AH0", "K"],
    Zephaniah: ["Z", "EH2", "F", "AH0", "N", "AY1", "AH0"],
    Haggai: ["HH", "AE1", "G", "AY2"],
    Zechariah: ["Z", "EH2", "K", "ER0", "AY1", "AH0"],
    Malachi: ["M", "AE1", "L", "AH0", "K", "AY2"],
    Matthew: ["M", "AE1", "TH", "Y", "UW0"],
    Mark: ["M", "AA1", "R", "K"],
    Luke: ["L", "UW1", "K"],
    John: ["JH", "AA1", "N"],
    Acts: ["AE1", "K", "T", "S"],
    Romans: ["R", "OW1", "M", "AH0", "N", "Z"],
    Corinthians: ["K", "ER0", "IH1", "N", "TH", "IY0", "AH0", "N", "Z"],
    Galatians: ["G", "AH0", "L", "EY1", "SH", "AH0", "N", "Z"],
    Ephesians: ["IH0", "F", "IY1", "ZH", "AH0", "N", "Z"],
    Philippians: ["F", "IH0", "L", "IH1", "P", "IY0", "AH0", "N", "Z"],
    Colossians: ["K", "AH0", "L", "AA1", "SH", "AH0", "N", "Z"],
    Thessalonians: ["TH", "EH2", "S", "AH0", "L", "OW1", "N", "IY0", "AH0", "N", "Z"],
    Timothy: ["T", "IH1", "M", "AH0", "TH", "IY0"],
    Titus: ["T", "AY1", "T", "AH0", "S"],
    Philemon: ["F", "AY0", "L", "IY1", "M", "AH0", "N"],
    Hebrews: ["HH", "IY1", "B", "R", "UW0", "Z"],
    James: ["JH", "EY1", "M", "Z"],
    Peter: ["P", "IY1", "T", "ER0"],
    Jude: ["JH", "UW1", "D"],
    Revelation: ["R", "EH2", "V", "AH0", "L", "EY1", "SH", "AH0", "N"]
}

const NUMBER_ARPABET: Record<string, string[]> = {
    one: ["W", "AH1", "N"],
    two: ["T", "UW1"],
    three: ["TH", "R", "IY1"],
    four: ["F", "AO1", "R"],
    five: ["F", "AY1", "V"],
    six: ["S", "IH1", "K", "S"],
    seven: ["S", "EH1", "V", "AH0", "N"],
    eight: ["EY1", "T"],
    nine: ["N", "AY1", "N"],
    ten: ["T", "EH1", "N"],
    eleven: ["IH0", "L", "EH1", "V", "AH0", "N"],
    twelve: ["T", "W", "EH1", "L", "V"],
    thirteen: ["TH", "ER1", "T", "IY1", "N"],
    fourteen: ["F", "AO1", "R", "T", "IY1", "N"],
    fifteen: ["F", "IH1", "F", "T", "IY1", "N"],
    sixteen: ["S", "IH1", "K", "S", "T", "IY1", "N"],
    seventeen: ["S", "EH1", "V", "AH0", "N", "T", "IY1", "N"],
    eighteen: ["EY1", "T", "IY1", "N"],
    nineteen: ["N", "AY1", "N", "T", "IY1", "N"],
    twenty: ["T", "W", "EH1", "N", "T", "IY0"]
}

const VERSE_PHONEMES = ["V", "ER1", "S"]
const CHAPTER_PHONEMES = ["CH", "AE1", "P", "T", "ER0"]

// Articulatory binary vectors inspired by PanPhon:
// [vowel, voiced, nasal, fricative, stop, affricate, liquid, glide, labial, dental, alveolar, palatal, velar, glottal, front, back, high, low]
type ArticulatoryVec = readonly number[]

const PHONEME_FEATURES: Record<string, ArticulatoryVec> = {
    AA: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1],
    AE: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1],
    AH: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    AO: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0],
    AW: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1],
    AY: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1],
    EH: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    ER: [1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    EY: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0],
    IH: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0],
    IY: [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0],
    OW: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0],
    OY: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0],
    UH: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0],
    UW: [1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0],
    B: [0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    CH: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
    D: [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    DH: [0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
    F: [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    G: [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    HH: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    JH: [0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
    K: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    L: [0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    M: [0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    N: [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    NG: [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    P: [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    R: [0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    S: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    SH: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
    T: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    TH: [0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
    V: [0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    W: [0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    Y: [0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
    Z: [0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    ZH: [0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]
}

// Explicit cross-accent substitution discounts (Nigerian/African/Caribbean/Indian/European English <-> General American)
const CONFUSION_DISCOUNTS: Record<string, number> = {
    "V:B": 0.14,
    "V:W": 0.16,
    "V:F": 0.16,
    "B:P": 0.22,
    "TH:T": 0.15,
    "TH:S": 0.18,
    "TH:F": 0.18,
    "DH:D": 0.14,
    "DH:Z": 0.18,
    "T:D": 0.2,
    "K:G": 0.22,
    "S:Z": 0.16,
    "S:SH": 0.2,
    "CH:SH": 0.18,
    "ER:EH": 0.18,
    "ER:IH": 0.18,
    "ER:AH": 0.16,
    "ER:AA": 0.22,
    "OW:UW": 0.18,
    "OW:AO": 0.18,
    "OW:AA": 0.22,
    "EH:AE": 0.18,
    "IH:IY": 0.16,
    "AE:AA": 0.22,
    "AH:AA": 0.18
}

// Words that must never be warped into Bible book names or chapter/verse keywords when standalone/unanchored
const STOPWORD_GUARD = new Set([
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "day", "do", "does",
    "for", "from", "had", "has", "have", "he", "her", "here", "him", "his", "how",
    "i", "if", "in", "into", "is", "it", "its", "man", "may", "me", "my", "no",
    "not", "now", "of", "on", "one", "or", "our", "out", "place", "she", "so",
    "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "those", "time", "to", "us", "was", "way", "we", "were", "west", "what",
    "when", "where", "which", "who", "will", "with", "word", "words", "you", "your"
])

// Everyday English words that must not be turned into "verse <num>" even right after a chapter number
const NON_VERSE_SLOT_WORDS = new Set([
    "ago", "all", "and", "are", "away", "back", "before", "called", "can", "come",
    "day", "days", "down", "ended", "explain", "explains", "for", "from", "gives",
    "going", "good", "had", "has", "have", "here", "his", "in", "into", "is",
    "mean", "means", "more", "next", "now", "of", "on", "only", "or", "out",
    "over", "part", "read", "reads", "right", "said", "say", "says", "she",
    "should", "show", "shows", "so", "speaks", "starts", "still", "talk", "talks",
    "tells", "that", "the", "then", "there", "these", "they", "this", "through",
    "to", "today", "together", "told", "too", "under", "up", "was", "we", "well",
    "were", "what", "when", "where", "which", "who", "will", "with", "you"
])

let cmuDictCache: Record<string, string> | null = null
let cmuLoadPromise: Promise<void> | null = null

/**
 * Lazily imports `cmu-pronouncing-dictionary` (ESM) once so 134,000+ English words get exact CMU ARPAbet.
 */
export function ensureCmuDictLoaded(): Promise<void> {
    if (cmuDictCache) return Promise.resolve()
    if (!cmuLoadPromise) {
        cmuLoadPromise = import("cmu-pronouncing-dictionary")
            .then((mod) => {
                if (mod?.dictionary && typeof mod.dictionary === "object") {
                    cmuDictCache = mod.dictionary as Record<string, string>
                }
            })
            .catch(() => {})
    }
    return cmuLoadPromise
}

// Trigger lazy load on module import (non-blocking)
void ensureCmuDictLoaded()

function stripStress(phoneme: string): string {
    return phoneme.replace(/[0-2]$/, "")
}

function phonemeSubCost(aRaw: string, bRaw: string): number {
    const a = stripStress(aRaw)
    const b = stripStress(bRaw)
    if (a === b) return 0

    const d = CONFUSION_DISCOUNTS[`${a}:${b}`] ?? CONFUSION_DISCOUNTS[`${b}:${a}`]
    if (d !== undefined) return d

    const va = PHONEME_FEATURES[a]
    const vb = PHONEME_FEATURES[b]
    if (!va || !vb) return 0.9

    // Consonant vs Vowel mismatch stays expensive unless ER/vowel glide
    if (va[0] !== vb[0]) {
        if ((a === "ER" || b === "ER" || a === "W" || b === "W" || a === "R" || b === "R" || a === "Y" || b === "Y") && va[1] === vb[1]) {
            return 0.42
        }
        return 0.92
    }

    let diff = 0
    for (let i = 0; i < va.length; i++) {
        if (va[i] !== vb[i]) diff++
    }
    return Math.min(0.88, diff / 8)
}

function phonemeGapCost(pRaw: string): number {
    const p = stripStress(pRaw)
    // Unstressed schwa, non-rhotic R, weak coda stops (K, T, D), and glottal HH drop cleanly across accents
    if (p === "AH" || p === "ER" || p === "R" || p === "HH") return 0.36
    if (p === "K" || p === "T" || p === "D" || p === "Z" || p === "S") return 0.45
    return 0.65
}

/**
 * Pure-JS English letter-to-sound G2P fallback when CMUdict misses OOV words
 * (e.g., "exudus", "esodo", "estudosh", "bist", "du", "shaptawan", "habakuk").
 */
export function englishTokenToArpabet(rawWord: string): string[] {
    const w = rawWord.toLowerCase().replace(/[^a-z]/g, "")
    if (!w) return []

    const directCmu = cmuDictCache?.[w]
    if (directCmu) {
        return directCmu.trim().split(/\s+/).filter(Boolean)
    }

    const phones: string[] = []
    let i = 0
    while (i < w.length) {
        const rest = w.slice(i)

        if (rest.startsWith("tion") || rest.startsWith("sion")) {
            phones.push("SH", "AH0", "N")
            i += 4
        } else if (rest.startsWith("ch")) {
            phones.push("CH")
            i += 2
        } else if (rest.startsWith("sh")) {
            phones.push("SH")
            i += 2
        } else if (rest.startsWith("th")) {
            phones.push("TH")
            i += 2
        } else if (rest.startsWith("ph")) {
            phones.push("F")
            i += 2
        } else if (rest.startsWith("qu")) {
            phones.push("K", "W")
            i += 2
        } else if (rest.startsWith("ng")) {
            phones.push("NG")
            i += 2
        } else if (rest.startsWith("oo")) {
            phones.push("UW1")
            i += 2
        } else if (rest.startsWith("ee") || rest.startsWith("ea")) {
            phones.push("IY1")
            i += 2
        } else if (rest.startsWith("ou") || rest.startsWith("ow")) {
            phones.push("OW1")
            i += 2
        } else if (rest.startsWith("er") || rest.startsWith("ir") || rest.startsWith("ur")) {
            phones.push("ER0")
            i += 2
        } else {
            const ch = w[i]
            const next = w[i + 1] || ""
            if (ch === w[i + 1] && !"eo".includes(ch)) {
                i++
                continue
            }
            switch (ch) {
                case "a":
                    phones.push(i === 0 ? "AE1" : "AH0")
                    break
                case "b":
                    phones.push("B")
                    break
                case "c":
                    phones.push("eiy".includes(next) ? "S" : "K")
                    break
                case "d":
                    phones.push("D")
                    break
                case "e":
                    if (i === w.length - 1 && w.length > 3) break
                    phones.push("EH1")
                    break
                case "f":
                    phones.push("F")
                    break
                case "g":
                    phones.push("eiy".includes(next) ? "JH" : "G")
                    break
                case "h":
                    if (i === 0 || "aeiou".includes(next)) phones.push("HH")
                    break
                case "i":
                    phones.push("IH1")
                    break
                case "j":
                    phones.push("JH")
                    break
                case "k":
                    phones.push("K")
                    break
                case "l":
                    phones.push("L")
                    break
                case "m":
                    phones.push("M")
                    break
                case "n":
                    phones.push("N")
                    break
                case "o":
                    phones.push(i === w.length - 1 ? "OW1" : "AA1")
                    break
                case "p":
                    phones.push("P")
                    break
                case "q":
                    phones.push("K")
                    break
                case "r":
                    phones.push("R")
                    break
                case "s":
                    phones.push("S")
                    break
                case "t":
                    phones.push("T")
                    break
                case "u":
                    phones.push(i === w.length - 1 ? "UW1" : "AH0")
                    break
                case "v":
                    phones.push("V")
                    break
                case "w":
                    phones.push("W")
                    break
                case "x":
                    phones.push("K", "S")
                    break
                case "y":
                    phones.push(i === 0 ? "Y" : "IY0")
                    break
                case "z":
                    phones.push("Z")
                    break
            }
            i++
        }
    }
    return phones
}

export function phraseToArpabet(phrase: string): string[] {
    const words = phrase.trim().split(/\s+/).filter(Boolean)
    const out: string[] = []
    for (const w of words) {
        const lower = w.toLowerCase().replace(/[^a-z]/g, "")
        if (!lower) continue
        if (NUMBER_ARPABET[lower]) {
            out.push(...NUMBER_ARPABET[lower])
        } else {
            out.push(...englishTokenToArpabet(lower))
        }
    }
    return out
}

/**
 * Articulatory weighted Levenshtein similarity between two phoneme sequences in [0, 1].
 */
export function phonemeSimilarity(seqA: string[], seqB: string[]): number {
    if (!seqA.length || !seqB.length) return 0
    const m = seqA.length
    const n = seqB.length
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))

    for (let i = 1; i <= m; i++) dp[i][0] = dp[i - 1][0] + phonemeGapCost(seqA[i - 1])
    for (let j = 1; j <= n; j++) dp[0][j] = dp[0][j - 1] + phonemeGapCost(seqB[j - 1])

    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const sub = dp[i - 1][j - 1] + phonemeSubCost(seqA[i - 1], seqB[j - 1])
            const del = dp[i - 1][j] + phonemeGapCost(seqA[i - 1])
            const ins = dp[i][j - 1] + phonemeGapCost(seqB[j - 1])
            dp[i][j] = Math.min(sub, del, ins)
        }
    }

    const maxCost = Math.max(m, n) * 0.72
    return Math.max(0, Math.min(1, 1 - dp[m][n] / Math.max(0.5, maxCost)))
}

function consonantSkeleton(word: string): string {
    const low = word.toLowerCase().replace(/[^a-z]/g, "")
    if (!low) return ""
    const mapped = low
        .replace(/ph/g, "f")
        .replace(/sh|ti(?=[ao])/g, "s")
        .replace(/ch/g, "k")
        .replace(/c(?=[eiy])/g, "s")
        .replace(/c/g, "k")
        .replace(/v/g, "b")
        .replace(/z/g, "s")
        .replace(/j/g, "g")
        .replace(/q/g, "k")
        .replace(/([a-z])\1+/g, "$1")
    let out = ""
    for (let i = 0; i < mapped.length; i++) {
        const ch = mapped[i]
        if (i === 0 || !"aeiouhwy".includes(ch)) out += ch
    }
    return out.replace(/([a-z])\1+/g, "$1")
}

function consonantSkeletonSimilarity(rawA: string, rawB: string): number {
    const a = consonantSkeleton(rawA)
    const b = consonantSkeleton(rawB)
    if (!a || !b) return 0
    const m = a.length
    const n = b.length
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
        }
    }
    const lcs = dp[m][n]
    let score = (2 * lcs) / (m + n)
    if (a[0] === b[0]) score += 0.08
    if (a.slice(0, 2) === b.slice(0, 2)) score += 0.08
    if (a[m - 1] === b[n - 1]) score += 0.05
    return Math.min(1, score)
}

const SINGLE_BOOK_PHONEMES: Array<{ book: string; phones: string[]; firstChar: string }> = CANONICAL_BOOKS_66.filter((b) => !/^\d\s/.test(b) && !b.includes(" "))
    .concat(["Psalm"])
    .map((book) => ({
        book,
        phones: BOOK_ARPABET[book] || phraseToArpabet(book),
        firstChar: book[0].toLowerCase()
    }))

const VERSE_TARGET_LIST: Array<{ refText: string; phones: string[] }> = Object.entries(NUMBER_ARPABET)
    .slice(0, 20)
    .map(([, numPhones], idx) => ({ refText: `verse ${idx + 1}`, phones: [...VERSE_PHONEMES, ...numPhones] }))

const QUOTE_STARTER_GUARD = new Set([
    "but", "for", "before", "sanctify", "bless", "blessed", "lord", "god", "and", "the",
    "in", "that", "who", "when", "if", "let", "be", "give", "thank", "hear", "behold", "verily"
])

function isStopwordSpan(span: string): boolean {
    const tokens = span
        .toLowerCase()
        .replace(/[^a-z\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
    if (!tokens.length) return true
    return tokens.every((t) => STOPWORD_GUARD.has(t) || NON_VERSE_SLOT_WORDS.has(t))
}

/**
 * Aligns a candidate pre-anchor book phrase against canonical Bible books using articulatory phonemes.
 * Rejects pure stopword phrases (e.g. "At the", "in one").
 */
export function alignBookCandidate(
    phrase: string,
    minScore = 0.72
): { book: string; score: number; runnerUp?: { book: string; score: number } } | null {
    const clean = phrase
        .replace(/[^A-Za-z\s]/g, " ")
        .replace(/([A-Za-z])\1{2,}/g, "$1")
        .replace(/\s+/g, " ")
        .trim()
    if (clean.length < 3 || isStopwordSpan(clean)) return null

    const normalizedExisting = normalizeBookName(clean)
    if (BOOK_ARPABET[normalizedExisting] || CANONICAL_BOOKS_66.includes(normalizedExisting)) {
        return { book: normalizedExisting, score: 1 }
    }

    const phones = phraseToArpabet(clean)
    if (phones.length < 2) return null

    let best: { book: string; score: number } | null = null
    let runnerUp: { book: string; score: number } | null = null

    for (const entry of SINGLE_BOOK_PHONEMES) {
        if (Math.abs(entry.phones.length - phones.length) > Math.max(4, Math.floor(entry.phones.length * 0.65))) continue
        const sim = phonemeSimilarity(phones, entry.phones)
        const skel = consonantSkeletonSimilarity(clean, entry.book)
        const bonus = clean[0].toLowerCase() === entry.firstChar ? 0.04 : 0
        const score = Math.min(1, sim * 0.8 + skel * 0.22 + bonus)
        if (!best || score > best.score) {
            runnerUp = best
            best = { book: entry.book, score }
        } else if (!runnerUp || score > runnerUp.score) {
            runnerUp = { book: entry.book, score }
        }
    }

    if (!best || best.score < minScore) return null
    return {
        book: best.book,
        score: best.score,
        runnerUp: runnerUp && runnerUp.score >= minScore - 0.08 ? runnerUp : undefined
    }
}

const BOOK_ANCHOR_CAPTURE = CANONICAL_BOOKS_66.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")
const SLOT_NUMBER_RE = `(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)`
const PRE_ANCHOR_BOOK_SLOT_RE = new RegExp(
    `\\b([A-Za-z]{3,18})\\b(?=\\s+(?:chapter|ch\\.?)\\s+${SLOT_NUMBER_RE}\\b|\\s+${SLOT_NUMBER_RE}\\s+(?:verse|verses|ver|ves|vs\\.?|v\\.?|and)(?:\\s+[A-Za-z]{1,2})?\\s+${SLOT_NUMBER_RE}\\b|\\s+(?:verse|verses|ver|ves|vs\\.?|v\\.?)\\s+${SLOT_NUMBER_RE}\\b)`,
    "gi"
)
const DOWNSTREAM_CHAPTER_VERSE_RE = new RegExp(
    `(\\b(?:${BOOK_ANCHOR_CAPTURE})\\b[\\s,]*(?:\\s*(?:does|is|was))?[\\s,]+(?:chapter|ch\\.?)\\s+${SLOT_NUMBER_RE}[\\s,]*)(?!verse\\b|chapter\\b)([A-Za-z]+(?:\\s+[A-Za-z]+){0,1})([?!.,;:]*(?=\\s|$))`,
    "gi"
)
const DOWNSTREAM_DIRECT_VERSE_RE = new RegExp(
    `(\\b(?:${BOOK_ANCHOR_CAPTURE})[\\s,]+${SLOT_NUMBER_RE}[\\s,]+)(?!verse\\b)([A-Za-z]+(?:\\s+[A-Za-z]+){0,1})([?!.,;:]*(?=\\s|$))`,
    "gi"
)

/**
 * Structurally gated phoneme repair for:
 * 1) Garbled book names directly preceding "chapter <num>" or "<num> verse <num>"
 * 2) Accent-distorted downstream "verse <num>" slots ("bestow", "bist du") strictly AFTER "<Book> ... chapter <num>"
 *
 * Guarded against everyday phrases like "At the one west" or "At the one place".
 */
export function repairAccentedBookAndVerseSlots(text: string): string {
    if (!text) return text

    let out = text

    // Step 1: Repair 1-word pre-anchor book slot immediately before "chapter <num>", "<num> verse <num>", "<num> and <num>", or "verse <num>"
    out = out.replace(PRE_ANCHOR_BOOK_SLOT_RE, (full, candidate) => {
        const low = candidate.toLowerCase()
        if (STOPWORD_GUARD.has(low) || NON_VERSE_SLOT_WORDS.has(low) || NUMBER_ARPABET[low]) return full
        if (BOOK_ARPABET[normalizeBookName(candidate)]) return full
        const hit = alignBookCandidate(candidate, 0.7)
        if (!hit) return full
        if (hit.score < 0.74 && hit.runnerUp && hit.score - hit.runnerUp.score < 0.08) return full
        if (hit.runnerUp && hit.score - hit.runnerUp.score < 0.03) return full
        return hit.book
    })

    // Step 2: Repair "verse <num>" phonetically garbled into OOV/foreign tokens ("bestow", "bist du")
    // STRICTLY when anchored downstream of "<Book>[,] [noise?] chapter <num>" inside the same sentence/clause!
    out = out.replace(DOWNSTREAM_CHAPTER_VERSE_RE, (full, anchorPrefix, tailPhrase, punct) => {
        const words = tailPhrase.trim().split(/\s+/)
        if (!words.length || words.every((w: string) => NON_VERSE_SLOT_WORDS.has(w.toLowerCase()))) return full
        const w0 = words[0].toLowerCase()
        // Never overwrite an already-valid spoken number word ("1 Peter chapter 3, fifteen" must NOT become "verse 4"!) or verse-quote starter
        if (/^\d+$/.test(w0) || NUMBER_ARPABET[w0] || QUOTE_STARTER_GUARD.has(w0)) return full
        const tailPhones = phraseToArpabet(tailPhrase)
        if (tailPhones.length < 3) return full

        let bestVerse: { refText: string; score: number } | null = null
        for (const target of VERSE_TARGET_LIST) {
            const sim = phonemeSimilarity(tailPhones, target.phones)
            if (!bestVerse || sim > bestVerse.score) {
                bestVerse = { refText: target.refText, score: sim }
            }
        }

        if (!bestVerse || bestVerse.score < 0.72) return full
        const cleanPrefix = anchorPrefix
            .replace(/,\s*(?=(?:chapter|ch\.?)\b)/i, " ")
            .replace(/\b(?:does|is|was)\s+(?=chapter\b)/i, "")
            .replace(/,\s*$/, " ")
        return `${cleanPrefix}${bestVerse.refText}${punct}`
    })

    // Step 3: Recover garbled "verse <num>" directly after "<Book>[,] <num>[,]" ("Esther, 1, bist du")
    out = out.replace(DOWNSTREAM_DIRECT_VERSE_RE, (full, anchorPrefix, tailPhrase, punct) => {
        const words = tailPhrase.trim().split(/\s+/)
        if (!words.length || words.every((w: string) => NON_VERSE_SLOT_WORDS.has(w.toLowerCase()))) return full
        const w0 = words[0].toLowerCase()
        if (/^\d+$/.test(w0) || NUMBER_ARPABET[w0] || QUOTE_STARTER_GUARD.has(w0)) return full
        const tailPhones = phraseToArpabet(tailPhrase)
        if (tailPhones.length < 3) return full

        let bestVerse: { refText: string; score: number } | null = null
        for (const target of VERSE_TARGET_LIST) {
            const sim = phonemeSimilarity(tailPhones, target.phones)
            if (!bestVerse || sim > bestVerse.score) {
                bestVerse = { refText: target.refText, score: sim }
            }
        }
        if (!bestVerse || bestVerse.score < 0.75) return full
        return `${anchorPrefix.replace(/,\s*$/, " ")}${bestVerse.refText}${punct}`
    })

    return out
}

export function alignChapterKeyword(word: string): boolean {
    const lower = word.toLowerCase().replace(/[^a-z]/g, "")
    if (lower.length < 4 || STOPWORD_GUARD.has(lower)) return false
    const sim = phonemeSimilarity(englishTokenToArpabet(lower), CHAPTER_PHONEMES)
    return sim >= 0.74
}

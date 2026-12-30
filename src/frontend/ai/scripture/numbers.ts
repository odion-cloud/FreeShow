import { COMPOUND_CONNECTORS, HUNDREDS_WORDS, MULTILINGUAL_RANGE_WORDS, ORDINAL_UNIT_WORDS, REVERSE_COMPOUND_CONNECTORS, REVERSE_COMPOUND_TENS, REVERSE_COMPOUND_UNITS, SPECIAL_COMPLEX_NUMBERS, TEEN_WORDS, TENS_WORDS, UNIT_WORDS } from "./numberDictionary"

// Combined maps for single word replacements
export const ALL_NUMBER_WORDS: Record<string, number> = {
    ...UNIT_WORDS,
    ...TEEN_WORDS,
    ...TENS_WORDS,
    ...ORDINAL_UNIT_WORDS,
    ...HUNDREDS_WORDS,
    ...SPECIAL_COMPLEX_NUMBERS
}

const TENS_KEYS = Object.keys(TENS_WORDS)
    .sort((a, b) => b.length - a.length)
    .join("|")
const UNITS_KEYS = [...new Set([...Object.keys(UNIT_WORDS), ...Object.keys(ORDINAL_UNIT_WORDS)])].sort((a, b) => b.length - a.length).join("|")
const CONNECTOR_PATTERN = COMPOUND_CONNECTORS.join("|")

const RANGE_WORD_PATTERN = MULTILINGUAL_RANGE_WORDS.sort((a, b) => b.length - a.length).join("|")
const RANGE_REGEX = new RegExp(`\\b(\\d+)\\s*[,:]?\\s*(?:${RANGE_WORD_PATTERN})\\s*(\\d+)\\b`, "giu")

const COMPOUND_REGEX = new RegExp(`\\b(${TENS_KEYS})(?:[\\s-]+(?:${CONNECTOR_PATTERN})[\\s-]+|[\\s-]*)(${UNITS_KEYS})\\b`, "giu")

// German / Dutch / Norwegian reverse compounds like "einundzwanzig" (21), "eenentwintig" (21), "enogtjue" (21)
const REVERSE_UNITS_KEYS = REVERSE_COMPOUND_UNITS.join("|")
const REVERSE_TENS_KEYS = REVERSE_COMPOUND_TENS.join("|")
const REVERSE_CONNECTORS = REVERSE_COMPOUND_CONNECTORS.join("|")
const REVERSE_COMPOUND_REGEX = new RegExp(`\\b(${REVERSE_UNITS_KEYS})(?:${REVERSE_CONNECTORS})(${REVERSE_TENS_KEYS})\\b`, "giu")

// Special complex multi-word numbers sorted by length descending
const SPECIAL_KEYS = Object.keys(SPECIAL_COMPLEX_NUMBERS).sort((a, b) => b.length - a.length)
const SPECIAL_COMPLEX_REGEX = new RegExp(`\\b(${SPECIAL_KEYS.join("|")})\\b`, "giu")

// Sorted all numbers regex for single word replacement
const SORTED_NUMBER_WORDS = Object.keys(ALL_NUMBER_WORDS).sort((a, b) => b.length - a.length)
const SINGLE_NUMBER_REGEX = new RegExp(`\\b(${SORTED_NUMBER_WORDS.join("|")})\\b`, "giu")

const HUNDRED_WORD_KEYS = Object.keys(HUNDREDS_WORDS)
    .sort((a, b) => b.length - a.length)
    .join("|")
const CONTEXT_MULTIPLIER_WORDS: Record<string, number> = { to: 2, en: 1 }
const MULTIPLIER_WORDS = [...new Set([...Object.keys(UNIT_WORDS), ...Object.keys(ORDINAL_UNIT_WORDS), ...Object.keys(CONTEXT_MULTIPLIER_WORDS)])]
    .sort((a, b) => b.length - a.length)
    .join("|")
const NORWEGIAN_CONTEXT_NUMBER_RE = /(?<=\b(?:kapittel|kap\.?|vers|salme|og|til)\s+)(to|en)\b/giu

// Hundred regex: matches "2 cent 16", "deux cents seize", "to hundre og seksten", "one hundred and nineteen", etc.
const HUNDRED_PATTERN = new RegExp(`\\b(?:(\\d+|${MULTIPLIER_WORDS})\\s*)?(${HUNDRED_WORD_KEYS})\\s*(?:(?:${CONNECTOR_PATTERN})\\s*)?(\\d+|${SORTED_NUMBER_WORDS.join("|")})?\\b`, "giu")

export function normalizeNumbers(text: string, bookNames?: string[]): string {
    let normalized = text.toLowerCase()
    const bookFirstWords = bookNames?.length ? new Set(bookNames.map((b) => b.toLowerCase().split(/\s+/)[0])) : null

    // 0. Spoken & fused "oh"/"o"/"zero" 3-digit hundreds ("1 o3", "1 03", "1o3", "1 o 3", "one oh three" -> "103")
    normalized = normalized.replace(/\b(one|1)\s*(?:oh|o|zero|0)\s*([1-9])\b/giu, (_m, _h, u) => {
        const unitVal = parseInt(u, 10)
        return Number.isFinite(unitVal) ? String(100 + unitVal) : _m
    })
    normalized = normalized.replace(/\b(one|1)\s+(?:oh|o|zero|0)\s+(one|two|three|four|five|six|seven|eight|nine)\b/giu, (_m, _h, u) => {
        const unitVal = ALL_NUMBER_WORDS[u.toLowerCase()]
        return Number.isFinite(unitVal) ? String(100 + unitVal) : _m
    })

    // 0b. Spoken 100-150 without "hundred" after Psalm/chapter ("psalm one nineteen" -> "psalm 119", "psalm one twenty one" -> "psalm 121")
    normalized = normalized.replace(
        /\b(psalm|psalms|chapter)\s+(one|1)\s+(twenty|thirty|forty|fifty)(?:[-\s]+(one|two|three|four|five|six|seven|eight|nine|[1-9]))?\b/giu,
        (_m, kw, _h, dec, unit) => {
            const dVal = TENS_WORDS[dec.toLowerCase()] || 0
            const uVal = unit ? (ALL_NUMBER_WORDS[unit.toLowerCase()] ?? parseInt(unit, 10) ?? 0) : 0
            return `${kw} ${100 + dVal + uVal}`
        }
    )
    normalized = normalized.replace(
        /\b(psalm|psalms|chapter)\s+(one|1)\s+(ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|\d{2})\b/giu,
        (_m, kw, _h, rem) => {
            const rVal = ALL_NUMBER_WORDS[rem.toLowerCase()] ?? parseInt(rem, 10)
            return Number.isFinite(rVal) ? `${kw} ${100 + rVal}` : _m
        }
    )

    // 0c. Decade+zero digit speech ("chapter two zero" -> "chapter 20", "verse three zero" -> "verse 30")
    normalized = normalized.replace(/\b(chapter|verse|psalm|psalms)\s+(one|two|three|four|five|six|seven|eight|nine)\s+(?:zero|oh|o|0)\b/giu, (_m, kw, d) => {
        const dVal = UNIT_WORDS[d.toLowerCase()] || 0
        return dVal ? `${kw} ${dVal * 10}` : _m
    })

    // 1. Normalize "hundred" numbers (e.g., "deux cent seize" -> "216", "one hundred and nineteen" -> "119")
    normalized = normalized.replace(HUNDRED_PATTERN, (_match, hundredMultiplier, hundredWord, remainder) => {
        const baseHundredVal = HUNDREDS_WORDS[hundredWord.toLowerCase()] || 100
        let mult = 1
        if (hundredMultiplier) {
            const multKey = hundredMultiplier.toLowerCase()
            mult = ALL_NUMBER_WORDS[multKey] || CONTEXT_MULTIPLIER_WORDS[multKey] || parseInt(hundredMultiplier, 10) || 1
        }

        let rem = 0
        if (remainder) {
            rem = ALL_NUMBER_WORDS[remainder.toLowerCase()] || parseInt(remainder, 10) || 0
        }

        // If baseHundredVal already includes multiplier (e.g. doscientos = 200), don't multiply again
        const hundredTotal = baseHundredVal >= 200 ? baseHundredVal : mult * baseHundredVal
        return (hundredTotal + rem).toString()
    })

    // 2. Normalize special complex numbers (e.g. French "soixante-seize" -> 76, "quatre-vingt-dix-neuf" -> 99)
    normalized = normalized.replace(SPECIAL_COMPLEX_REGEX, (match) => {
        const val = SPECIAL_COMPLEX_NUMBERS[match.toLowerCase()]
        return val !== undefined ? val.toString() : match
    })

    // 3. Normalize German / Dutch / Norwegian reverse compounds (e.g. "einundzwanzig" -> "21", "eenentwintig" -> "21", "enogtjue" -> "21")
    normalized = normalized.replace(REVERSE_COMPOUND_REGEX, (_, unit, tens) => {
        const unitVal = UNIT_WORDS[unit.toLowerCase()] || 0
        const tensVal = TENS_WORDS[tens.toLowerCase()] || 0
        return (tensVal + unitVal).toString()
    })

    // 4. Normalize standard compound tens + units (e.g., "twenty five" -> "25", "vingt-trois" -> "23", "treinta y cinco" -> "35")
    normalized = normalized.replace(COMPOUND_REGEX, (_, tens, units) => {
        const tensVal = TENS_WORDS[tens.toLowerCase()] || 0
        const unitsVal = UNIT_WORDS[units.toLowerCase()] || ORDINAL_UNIT_WORDS[units.toLowerCase()] || 0
        return (tensVal + unitsVal).toString()
    })

    // 5. Convert single-word cardinal and ordinal numbers ("trois" -> "3", "seize" -> "16", "eighth" -> "8")
    normalized = normalized.replace(SINGLE_NUMBER_REGEX, (match, _p1, offset, str) => {
        const lower = match.toLowerCase()
        // Don't convert cardinal 1-3 words (e.g. "to", "en") right before a book name; numbered books use ordinals ("second", "andre")
        if (bookFirstWords && UNIT_WORDS[lower] !== undefined && UNIT_WORDS[lower] <= 3) {
            const nextWord = str.slice(offset + match.length).match(/^\s+([\p{L}]+)/u)?.[1]
            if (nextWord && bookFirstWords.has(nextWord)) return match
        }
        const val = ALL_NUMBER_WORDS[lower]
        return val !== undefined ? val.toString() : match
    })

    // 5b. Norwegian "to"/"en" only inside explicit chapter/verse/range contexts (protects English "turn to John")
    normalized = normalized.replace(NORWEGIAN_CONTEXT_NUMBER_RE, (_, w) => (w.toLowerCase() === "to" ? "2" : "1"))

    // 6. Normalize range keyword patterns (e.g., "1 through 6" -> "1-6", "1 à 6" -> "1-6", "1 bis 6" -> "1-6")
    normalized = normalized.replace(RANGE_REGEX, "$1-$2")

    return normalized
}

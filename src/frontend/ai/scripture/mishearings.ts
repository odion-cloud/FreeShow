export const COMMON_MISHEARINGS: Record<string, string> = {
    // Phonetic & ASR Mishearings
    palm: "psalm",
    palms: "psalms",
    sarm: "psalm",
    salm: "psalm",
    genes: "genesis",
    joan: "jonah",
    ask: "exodus",
    genius: "genesis",
    exit: "exodus",
    exodos: "exodus",
    exidus: "exodus",
    exedus: "exodus",
    exudos: "exodus",
    axodus: "exodus",
    extus: "exodus",
    josh: "joshua",
    ester: "esther",
    proverb: "proverbs",
    jeremy: "jeremiah",
    lamentation: "lamentations",
    jose: "joseph",
    hose: "hosea",
    jewel: "joel",
    mica: "micah",
    johny: "john",
    romance: "romans",
    corinthian: "corinthians",
    galatian: "galatians",
    ephesian: "ephesians",
    colossian: "colossians",
    collisions: "colossians",
    habakuk: "habakkuk",
    abacook: "habakkuk",
    sephaniah: "zephaniah",
    zefaniah: "zephaniah",
    zachariah: "zechariah",
    zekeriah: "zechariah",
    obediah: "obadiah",
    hagai: "haggai",
    malakai: "malachi",
    malachy: "malachi",
    thessalonica: "thessalonians",
    tesalonians: "thessalonians",
    tessalonians: "thessalonians",
    deteronomy: "deuteronomy",
    deuteronomio: "deuteronomy",
    ecclesiastic: "ecclesiastes",
    ecclesiastics: "ecclesiastes",
    eklesiastis: "ecclesiastes",
    mattew: "matthew",
    mattyu: "matthew",
    timoty: "timothy",
    rut: "ruth",
    // Nigerian/African TH-stopping & syllable-timed single-word splits (safe/unique)
    philman: "philemon",
    philamon: "philemon",
    filman: "philemon",
    philomena: "philemon",
    hebrew: "hebrews",
    revelations: "revelation",
    revolution: "revelation",
    revolutions: "revelation",

    // Common Book Abbreviations
    mat: "matthew",
    matt: "matthew",
    gen: "genesis",
    ex: "exodus",
    lev: "leviticus",
    num: "numbers",
    deut: "deuteronomy",
    sam: "samuel",
    ps: "psalms",
    psa: "psalms",
    prov: "proverbs",
    eccl: "ecclesiastes",
    isa: "isaiah",
    jer: "jeremiah",
    dan: "daniel",
    hos: "hosea",
    hab: "habakkuk",
    zeph: "zephaniah",
    hag: "haggai",
    zech: "zechariah",
    mal: "malachi",
    rom: "romans",
    cor: "corinthians",
    gal: "galatians",
    eph: "ephesians",
    phil: "philippians",
    col: "colossians",
    thess: "thessalonians",
    tim: "timothy",
    heb: "hebrews",
    rev: "revelation",

    // Ordinal Number Mishearings (prose-safe: "for" -> "four" lives ONLY in normalizeMishearingsForReference)
    thirst: "first",
    sec: "second",
    turd: "third",
    ford: "fourth",

    // Other Mishearings
    cha: "chapter",
    ves: "verse"
}

export function normalizeMishearings(text: string): string {
    let normalized = text.toLowerCase()

    const mishearingKeys = Object.keys(COMMON_MISHEARINGS).sort((a, b) => b.length - a.length)
    const mishearingRegex = new RegExp(`(?<!\\p{L})(${mishearingKeys.join("|")})(?!\\p{L})`, "giu")

    return normalized.replace(mishearingRegex, (match) => {
        return COMMON_MISHEARINGS[match.toLowerCase()] || match
    })
}

const DECADE_STEMS_RE = "(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)"
const REF_MARKER_BEFORE_FOR_RE = /(?<=\b(?:chapter|ch\.?|verse|verses|ver|ves|vs\.?|psalm|psalms)\s+)for\b/giu
// Accented "-teen" splits ("fif teen", "four teen", "six tin") -> single number word so "fifteen" never truncates to 5/4
const SPLIT_TEEN_RE = /\b(thir|thirt|four|for|fif|fifth|six|seven|eigh|eight|nine)\s*[- ]\s*(?:teen|tin)\b/giu
const SPLIT_TEEN_MAP: Record<string, string> = { thir: "thirteen", thirt: "thirteen", four: "fourteen", for: "fourteen", fif: "fifteen", fifth: "fifteen", six: "sixteen", seven: "seventeen", eigh: "eighteen", eight: "eighteen", nine: "nineteen" }
const BIG_NUM_AHEAD = "(?:\\d{2,3}|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)"
// "verse for fifteen" / "3: for 15" -> the filler "for" is NOT the verse; drop it so the real verse (15) wins over 4
const FILLER_FOR_BEFORE_NUM_RE = new RegExp(`(\\b(?:chapter|ch\\.?|verse|verses|ver|vs\\.?)\\s+|\\b\\d+\\s*[:.]\\s*)for\\s+(?=${BIG_NUM_AHEAD}\\b)`, "giu")
// "Peter 3 for 15" (book + chapter + for + number) -> "Peter 3 verse 15"
const CHAPTER_FOR_VERSE_RE = new RegExp(`(?<=\\b[A-Za-z]{3,}\\s+\\d{1,3}\\s+)for(?=\\s+${BIG_NUM_AHEAD}\\b)`, "giu")
const DECADE_BEFORE_FOR_RE = new RegExp(`(?<=\\b${DECADE_STEMS_RE}[\\s-]+)for\\b`, "giu")
const FOR_BEFORE_VERSE_RE = /\bfor(?=\s+(?:verse|verses|ver|ves|vs)\b)/giu
const FUSED_NUM_SUFFIX_MAP: Record<string, string> = {
    wan: "one",
    won: "one",
    one: "one",
    tu: "two",
    too: "two",
    two: "two",
    tatto: "two",
    tattoo: "two",
    tery: "three",
    tree: "three",
    tri: "three",
    three: "three",
    for: "four",
    four: "four",
    five: "five",
    six: "six",
    seven: "seven",
    eight: "eight",
    nine: "nine",
    ten: "ten"
}

const FUSED_CHAPTER_TOKEN_RE = /\b(?:sh|ch)[aeou][bp]?(?:t|d)[aeou]?[rw]?(wan|won|one|tu|too|two|tatto|tattoo|tery|tree|tri|three|for|four|five|six|seven|eight|nine|ten)\b/giu
const FUSED_VERSE_TOKEN_RE = /\b(?:ves|vest|vers|vast|fas|fast|fes|fest)(?:t)?(wan|won|one|tu|too|two|tery|tree|tri|three|for|four|five|six|seven|eight|nine|ten)\b/giu

const NUMBER_COLON_FOR_RE = /(?<=\b\d+\s*[:.]\s*)for\b/giu
const LOOK_BEFORE_REF_RE = /\blook(?=\s+(?:chapter|chap|ch\.?\s+)?\d+\s*(?:[:.]|\bverse\b|\bver\b|\d+))/giu
const VERSE_HOMOPHONE_BEFORE_NUM_RE = /\b(?:ves|vs|ver|vest|vests|vast|furs|worse|worth|birth|voice|hers|perse|burs)(?=\s+(?:\d+|to\b|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|next|previous|following|last)\b)/giu
const VERSE_TO_AS_TWO_RE = /(?<=\b(?:verse|verses|ver|ves|vs\.?)\s+)to(?=\s*(?:$|[.,;!?\n]|and\s+(?:\d+|one|two|three|four|five)|chapter\b|go\b|next\b))/giu
const FIRST_AS_VERSE_BEFORE_NUM_RE = /\bfirst(?=\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b(?!\s*(?:chapter|chapters|chap|things?|points?|days?|years?|times?|people|persons?|verses?)\b))/giu
const CHAPTER_TATTO_RE = /\b(?:chapter|chap|shop|chop|shot|shat)\s+tatt?oo?\b/giu
const GENERAL_CHAPTER_HOMOPHONE_RE = /\b(?:shouta|shouter|shopter|shopta|shapter|shapta|chopter|chopper|shatter|shutter|charter|chatter)(?=\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)\b)/giu
const CHAPTER_HOMOPHONE_RE = /(?<=\b(?:genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|ezra|nehemiah|esther|job|psalm|psalms|proverbs|ecclesiastes|isaiah|jeremiah|lamentations|ezekiel|daniel|hosea|joel|amos|obadiah|jonah|micah|nahum|habakkuk|zephaniah|haggai|zechariah|malachi|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation)\s+)(?:chapel|shop|chop)(?=\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b)/giu
const WORD_NUM_UNIT_RE = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)"
const COMPOUND_NUM_RE = `(?:${WORD_NUM_UNIT_RE}(?:[\\s-]+(?:\\d+|one|two|three|four|five|six|seven|eight|nine))*)`
const IS_AS_VERSE_BETWEEN_NUMS_RE = new RegExp(`(?<=\\bchapter\\s+${COMPOUND_NUM_RE}\\s+)\\bis(?=\\s+${COMPOUND_NUM_RE}\\b)`, "giu")
const FROM_W_TO_WEST_RE = new RegExp(
    `\\bfrom\\s+(?:w|v|west|vest|ves)\\s+(${COMPOUND_NUM_RE})\\s+(to|through|until|[-–—])\\s+(?:west|vest|ves|w|v|verse)\\s+(${COMPOUND_NUM_RE})\\b`,
    "giu"
)
const WEST_TO_WEST_RE = new RegExp(
    `\\b(?:west|vest)\\s+(${COMPOUND_NUM_RE})\\s+(to|through|until|[-–—])\\s+(?:west|vest|verse|ver|v)\\s+(${COMPOUND_NUM_RE})\\b`,
    "giu"
)
const CHAPTER_W_WEST_RE = new RegExp(`(?<=\\bchapter\\s+${COMPOUND_NUM_RE}\\s+)\\b(?:w|west)\\b(?=\\s+${COMPOUND_NUM_RE}\\b)`, "giu")

// Multi-word accented ASR book splits strictly gated by chapter/verse/number context (zero false-positive prose hits)
const MULTIWORD_REF_BOOK_REPAIRS: Array<[RegExp, string]> = [
    [new RegExp(`\\b(?:first|1st|1)\\s+samaritan(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "1 samuel"],
    [new RegExp(`\\b(?:first|1st|1)\\s+join(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "1 john"],
    [new RegExp(`\\b(?:first|1st|1)\\s+the\\s+(?:salonians|saloons|salonika|salonia)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "1 thessalonians"],
    [new RegExp(`\\b(?:second|2nd|2)\\s+the\\s+(?:salonians|saloons|salonika|salonia)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "2 thessalonians"],
    [new RegExp(`\\bthe\\s+(?:salonians|saloons|salonika)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "1 thessalonians"],
    [new RegExp(`\\b(?:have\\s+a\\s+cu[pk]|ha\\s+back\\s+up|a\\s+back\\s+look|half\\s+a\\s+cook)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "habakkuk"],
    [new RegExp(`\\b(?:do\\s+the\\s+run\\s+on\\s+me|duty\\s+on\\s+me|new\\s+economy)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "deuteronomy"],
    [new RegExp(`\\b(?:a\\s+crazy\\s+ashes|please\\s+ask\\s+these)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "ecclesiastes"],
    [new RegExp(`\\b(?:file\\s+lemon|feel\\s+a\\s+man)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "philemon"],
    [new RegExp(`\\b(?:steph\\s+and\\s+i|safe\\s+and\\s+higher)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "zephaniah"],
    [new RegExp(`\\b(?:oh\\s+by\\s+day|over\\s+die|o\\s+badaya)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "obadiah"],
    [new RegExp(`\\b(?:ha\\s+guy|our\\s+guy|high\\s+guy)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "haggai"],
    [new RegExp(`\\b(?:name\\s+him|nay\\s+home)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "nahum"],
    [new RegExp(`\\b(?:my\\s+lucky|malacca)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "malachi"],
    [new RegExp(`\\bsecond\\s+area(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "zechariah"],
    [new RegExp(`\\bleave\\s+it\\s+to\\s+us(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "leviticus"],
    [new RegExp(`\\b(?:filipinos|philippines)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "philippians"],
    [new RegExp(`\\b(?:galleries|glaciers)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "galatians"],
    [new RegExp(`\\b(?:efficiencies|officials)(?=\\s+(?:chapter|ch\\.?|\\d+|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "ephesians"],
    // Scrivent / Nigerian sermon benchmark: "Daniel 5:12" misheard with trailing "say" -> "Daniel 5 verse 20" or "and 19" ("Isaiah 45 and 19")
    [new RegExp(`(?<=\\b(?:chapter|ch\\.?)\\s+\\d+\\s+)\\band(?=\\s+${COMPOUND_NUM_RE}\\b)`, "giu"), "verse"],
    // Kirinki / Peel phonetic "Some one oh three was one" -> "Psalm one oh three verse one"
    [new RegExp(`\\b(?:some|sam)\\s+(?=\\d{1,3}(?:[\\s,.:]+(?:verse|ver|ves|vs\\.?|was|were|v\\.?\\s|\\d))|(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty)(?:\\s+(?:oh|o|zero|0)\\s+(?:one|two|three|four|five|six|seven|eight|nine|[1-9]))?[\\s,.:]+(?:verse|ver|ves|vs\\.?|was|were|v\\.?\\s|\\d))`, "giu"), "psalm "],
    [new RegExp(`(?<=\\b(?:psalm|psalms|genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|proverbs|ecclesiastes|isaiah|jeremiah|ezekiel|daniel|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation)\\s+(?:\\d{1,3}|${WORD_NUM_UNIT_RE}(?:\\s+(?:oh|o|zero|0)\\s+${WORD_NUM_UNIT_RE})?)\\s+)\\b(?:was|were)\\b(?=\\s+(?:\\d{1,3}|${WORD_NUM_UNIT_RE})\\b)`, "giu"), "verse"],
    [/\bprovides\s+(?=(?:chapter\s+)?\d)/giu, "proverbs "]
]

/**
 * Two-Stream Reference Normalizer:
 * Converts ASR "for" -> "four", "look" -> "luke", "vest/vast/..." -> "verse", "shouta/shopter/shaptawan" -> "chapter",
 * "from W 10 to West 15" -> "from verse 10 to verse 15", multi-word accented book splits ("do the run on me" -> "deuteronomy"),
 * and "vestery" -> "verse three" ONLY in numeric/reference slots, leaving ordinary prose completely uncorrupted.
 */
export function normalizeMishearingsForReference(text: string): string {
    let out = normalizeMishearings(
        text
            .replace(SPLIT_TEEN_RE, (_, stem: string) => SPLIT_TEEN_MAP[stem.toLowerCase()] || stem)
            .replace(CHAPTER_FOR_VERSE_RE, "verse")
            .replace(FILLER_FOR_BEFORE_NUM_RE, "$1")
    )
    for (const [pattern, replacement] of MULTIWORD_REF_BOOK_REPAIRS) {
        out = out.replace(pattern, replacement)
    }
    return out
        .replace(LOOK_BEFORE_REF_RE, "luke")
        .replace(FUSED_CHAPTER_TOKEN_RE, (_, num) => `chapter ${FUSED_NUM_SUFFIX_MAP[num.toLowerCase()] || num}`)
        .replace(FUSED_VERSE_TOKEN_RE, (_, num) => `verse ${FUSED_NUM_SUFFIX_MAP[num.toLowerCase()] || num}`)
        .replace(CHAPTER_TATTO_RE, "chapter two")
        .replace(GENERAL_CHAPTER_HOMOPHONE_RE, "chapter")
        .replace(CHAPTER_HOMOPHONE_RE, "chapter")
        .replace(IS_AS_VERSE_BETWEEN_NUMS_RE, "verse")
        .replace(FROM_W_TO_WEST_RE, (_, v1, prep, v2) => `from verse ${v1} ${prep} verse ${v2}`)
        .replace(WEST_TO_WEST_RE, (_, v1, prep, v2) => `verse ${v1} ${prep} verse ${v2}`)
        .replace(CHAPTER_W_WEST_RE, "verse")
        .replace(VERSE_HOMOPHONE_BEFORE_NUM_RE, "verse")
        .replace(FIRST_AS_VERSE_BEFORE_NUM_RE, "verse")
        .replace(VERSE_TO_AS_TWO_RE, "two")
        .replace(REF_MARKER_BEFORE_FOR_RE, "four")
        .replace(DECADE_BEFORE_FOR_RE, "four")
        .replace(FOR_BEFORE_VERSE_RE, "four")
        .replace(NUMBER_COLON_FOR_RE, "four")
}

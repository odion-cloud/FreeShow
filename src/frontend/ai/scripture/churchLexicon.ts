import type { SttEngineOptions } from "../../../types/ai/AiSettings"

export interface LexiconEntry {
    content: string
    sounds_like?: string[]
}

export const CANONICAL_BOOKS_66 = [
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy",
    "Joshua", "Judges", "Ruth", "1 Samuel", "2 Samuel",
    "1 Kings", "2 Kings", "1 Chronicles", "2 Chronicles", "Ezra",
    "Nehemiah", "Esther", "Job", "Psalms", "Proverbs",
    "Ecclesiastes", "Song of Solomon", "Isaiah", "Jeremiah", "Lamentations",
    "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
    "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk",
    "Zephaniah", "Haggai", "Zechariah", "Malachi",
    "Matthew", "Mark", "Luke", "John", "Acts",
    "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians",
    "Philippians", "Colossians", "1 Thessalonians", "2 Thessalonians", "1 Timothy",
    "2 Timothy", "Titus", "Philemon", "Hebrews", "James",
    "1 Peter", "2 Peter", "1 John", "2 John", "3 John",
    "Jude", "Revelation"
]

/**
 * High-value Biblical book names, biblical people/places, and exegetical/theological terms
 * paired with EasyPronunciation / Phonetizer & African/UK/US phonological ASR variants
 * (TH-stopping, schwa spelling shifts, US alveolar flapping, syllable splitting).
 */
export const BIBLICAL_PHONETIC_SEED: LexiconEntry[] = [
    // Hard-to-recognize Bible books
    { content: "Genesis", sounds_like: ["genes", "genius", "genesi", "jennessee", "jenesy"] },
    { content: "Exodus", sounds_like: ["esodo", "esodus", "ethodo", "estudosh", "exudos", "exodo", "extra dose", "exit us"] },
    { content: "Leviticus", sounds_like: ["levitico", "levitique", "leave it to us", "live with us"] },
    { content: "Deuteronomy", sounds_like: ["deteronomy", "deuteronomio", "toronomy", "do the run on me", "duty on me"] },
    { content: "1 Samuel", sounds_like: ["first samuel", "first samaritan"] },
    { content: "2 Samuel", sounds_like: ["second samuel"] },
    { content: "1 Chronicles", sounds_like: ["first chronicles", "first chronicle"] },
    { content: "2 Chronicles", sounds_like: ["second chronicles", "second chronicle"] },
    { content: "Nehemiah", sounds_like: ["nehemia", "nea maya", "nia maya"] },
    { content: "Esther", sounds_like: ["ester"] },
    { content: "Psalms", sounds_like: ["salms", "palms", "salmos", "psaumes"] },
    { content: "Psalm", sounds_like: ["salm", "palm", "salmo", "psaume"] },
    { content: "Proverbs", sounds_like: ["proverb", "provides", "proides", "provabs", "proverbi"] },
    { content: "Ecclesiastes", sounds_like: ["ecclesiastic", "eklesiastis", "ecclesiastics", "please ask these"] },
    { content: "Song of Solomon", sounds_like: ["song of songs", "solomon"] },
    { content: "Isaiah", sounds_like: ["isaias", "isaie", "isaia", "eye zay uh"] },
    { content: "Jeremiah", sounds_like: ["jeremias", "geremia", "jeremy"] },
    { content: "Lamentations", sounds_like: ["lamentation"] },
    { content: "Ezekiel", sounds_like: ["ezequiel", "ezechiele", "e zekel"] },
    { content: "Hosea", sounds_like: ["hose", "jose", "o zay ah"] },
    { content: "Obadiah", sounds_like: ["obediah", "o badaya", "oh by day", "over die"] },
    { content: "Jonah", sounds_like: ["joan", "jona"] },
    { content: "Micah", sounds_like: ["mica", "my ka"] },
    { content: "Nahum", sounds_like: ["name him", "nay home", "na hum"] },
    { content: "Habakkuk", sounds_like: ["have a cook", "half a cook", "have a cup", "habakuk", "aba cook", "ha back up"] },
    { content: "Zephaniah", sounds_like: ["sephaniah", "zefaniah", "steph and i", "safe and higher"] },
    { content: "Haggai", sounds_like: ["hagai", "hagay", "ha guy", "high guy"] },
    { content: "Zechariah", sounds_like: ["zachariah", "zekeriah", "second area"] },
    { content: "Malachi", sounds_like: ["malakai", "malachy", "malacca", "my lucky"] },
    { content: "Matthew", sounds_like: ["mattyu", "mattew", "matteo", "mateo"] },
    { content: "Galatians", sounds_like: ["galatian", "ga lay shans", "galatas"] },
    { content: "Ephesians", sounds_like: ["ephesian", "efesios", "e fe shans"] },
    { content: "Philippians", sounds_like: ["fill up beans", "filipians", "philipians", "filipinos"] },
    { content: "Colossians", sounds_like: ["colossus", "colosians", "collosions", "collisions", "coal oceans", "call oceans", "clusions"] },
    { content: "Thessalonians", sounds_like: ["thessalonica", "tesalonians", "the salonians", "the saloons"] },
    { content: "Timothy", sounds_like: ["timoty", "timoteo"] },
    { content: "Titus", sounds_like: ["tigh dus", "titos"] },
    { content: "Philemon", sounds_like: ["feel a man", "file lemon", "philomen", "filemon", "filman", "philomena"] },
    { content: "Hebrews", sounds_like: ["hebrew", "hebreos", "hebreux"] },
    { content: "1 John", sounds_like: ["first john", "first join"] },
    { content: "Revelation", sounds_like: ["revelations", "revolution", "apocalypse"] },

    // Tricky Biblical People, Places & Tribes
    { content: "Melchizedek", sounds_like: ["melchisedec", "melkizedek", "milk is a deck", "mel keys a deck"] },
    { content: "Nebuchadnezzar", sounds_like: ["never can nezer", "nebuchadnezar", "never could measure"] },
    { content: "Zerubbabel", sounds_like: ["zerubabel", "zero babel", "the rubble bell"] },
    { content: "Jehoshaphat", sounds_like: ["jehoshafat", "jehova fat", "your house so fat"] },
    { content: "Mephibosheth", sounds_like: ["mefiboset", "me feeble set", "my fever set"] },
    { content: "Bartholomew", sounds_like: ["batolomyu", "but follow me", "bottle of mew"] },
    { content: "Nathanael", sounds_like: ["nathaniel", "not daniel"] },
    { content: "Gethsemane", sounds_like: ["getsemani", "get some money", "guest ceremony"] },
    { content: "Golgotha", sounds_like: ["golgota", "goal getter", "go gotta"] },
    { content: "Capernaum", sounds_like: ["kapernaum", "copper nail", "capable now"] },
    { content: "Laodicea", sounds_like: ["laodisia", "lay out to see", "loud is here"] },
    { content: "Bethsaida", sounds_like: ["betsaida"] },
    { content: "Hezekiah", sounds_like: ["ezekiah", "hezekaya"] },
    { content: "Nicodemus", sounds_like: ["nikodemus"] },
    { content: "Onesimus", sounds_like: ["onesimos"] },
    { content: "Sennacherib", sounds_like: ["senakerib"] },
    { content: "Artaxerxes", sounds_like: ["artaxerses"] },
    { content: "Shadrach", sounds_like: ["shedrack"] },
    { content: "Meshach", sounds_like: ["mishak"] },
    { content: "Abednego", sounds_like: ["abed nigo"] },
    { content: "Bethlehem", sounds_like: ["betlehem"] },
    { content: "Nazareth", sounds_like: ["nazaret"] },
    { content: "Jerusalem", sounds_like: ["yerusalem"] },
    { content: "Pharisees", sounds_like: ["farisees"] },
    { content: "Sadducees", sounds_like: ["saduces"] },
    { content: "Sanhedrin", sounds_like: ["sanhedrim"] },

    // Core Exegetical, Greek/Hebrew & Theological Vocabulary
    { content: "Propitiation", sounds_like: ["propiciation", "preposition", "proposition"] },
    { content: "Sanctification", sounds_like: ["santification", "signification"] },
    { content: "Justification", sounds_like: ["justifcation"] },
    { content: "Righteousness", sounds_like: ["right justness", "rightousness"] },
    { content: "Omnipotent", sounds_like: ["omni potent", "im potent"] },
    { content: "Omniscient", sounds_like: ["omni scient"] },
    { content: "Omnipresent", sounds_like: ["omni present"] },
    { content: "Parousia", sounds_like: ["per russia", "parusia"] },
    { content: "Chesed", sounds_like: ["hesed", "kissed"] },
    { content: "Koinonia", sounds_like: ["coinonia"] },
    { content: "Eschatology", sounds_like: ["eskatology"] },
    { content: "Expiation" },
    { content: "Consecration" },
    { content: "Restitution" },
    { content: "Pentecost" },
    { content: "Tabernacle" },
    { content: "Logos" },
    { content: "Rhema" },
    { content: "Zoe" },
    { content: "Charisma" },
    { content: "Agape" },
    { content: "Kairos" },
    { content: "Kenosis" },
    { content: "Elohim" },
    { content: "Adonai" },
    { content: "Jehovah" },
    { content: "Hallelujah", sounds_like: ["halleluia", "alleluia", "aleluia"] },
    { content: "chapter", sounds_like: ["shapter", "shopter", "chopter", "shouta"] },
    { content: "verse", sounds_like: ["vest", "ves", "ver"] },
    { content: "scripture", sounds_like: ["scriptures"] }
]

/**
 * Denominational, Pastor, Ministry & Sunday Sermon Vocabulary
 * (Living Faith / Winners' Chapel, Christ Embassy / LoveWorld, RCCG, Dunamis, Deeper Life,
 *  MFM, Streams of Joy / NSPPD, Salvation Ministries, and global Evangelical/Pentecostal terms).
 */
export const MINISTRY_LEXICON_ENTRIES: LexiconEntry[] = [
    // Living Faith / Winners' Chapel — Bishop David Oyedepo
    { content: "Oyedepo", sounds_like: ["oyedepoh", "o ye de po"] },
    { content: "Canaanland", sounds_like: ["canaan land", "canan land"] },
    { content: "Shiloh", sounds_like: ["shilo", "sheilo"] },
    { content: "Faith Tabernacle" },
    { content: "WOFBI", sounds_like: ["wofbi", "word of faith bible institute"] },
    { content: "Winners' Chapel", sounds_like: ["winners chapel"] },
    { content: "Dominion", sounds_like: ["dominion publishing house"] },
    { content: "Covenant Highway" },
    { content: "Turnaround", sounds_like: ["turn around", "turnaround encounters"] },
    { content: "Breaking Limits" },
    { content: "Kingdom Stewardship" },
    { content: "Prophetic Focus" },
    { content: "All-Round Rest" },
    { content: "Mantle" },
    { content: "Firstfruit", sounds_like: ["first fruit", "firstfruits"] },
    { content: "Tithe", sounds_like: ["tithing", "tithes"] },
    { content: "Anointing" },
    { content: "Unction" },

    // Christ Embassy / Believers' LoveWorld — Pastor Chris Oyakhilome
    { content: "Oyakhilome", sounds_like: ["oyakilome", "o ya ki lo me"] },
    { content: "Rhapsody of Realities", sounds_like: ["rhapsody of reality", "rhapsody"] },
    { content: "LoveWorld", sounds_like: ["love world", "believers loveworld"] },
    { content: "Higher Life Conference" },
    { content: "Healing School" },
    { content: "New Creation" },
    { content: "Christ-consciousness" },
    { content: "Speak forth" },

    // RCCG — Pastor E.A. Adeboye
    { content: "Adeboye", sounds_like: ["adeboy", "a de bo ye"] },
    { content: "Redemption Camp" },
    { content: "Holy Ghost Service" },
    { content: "Holy Ghost Congress" },
    { content: "Open Heavens" },
    { content: "Digging Deep" },
    { content: "Divine Elevation" },

    // Dunamis, Deeper Life, MFM, Streams of Joy, Salvation Ministries
    { content: "Enenche", sounds_like: ["enenshe"] },
    { content: "Glory Dome" },
    { content: "Seeds of Destiny" },
    { content: "Kumuyi", sounds_like: ["ku mu yi"] },
    { content: "Search the Scriptures" },
    { content: "Olukoya", sounds_like: ["o lu ko ya"] },
    { content: "Prayer City" },
    { content: "Power Must Change Hands" },
    { content: "NSPPD" },
    { content: "El-Roi", sounds_like: ["el roi", "el roy"] },
    { content: "Jerry Eze" },
    { content: "Ibiyeomie", sounds_like: ["ibiyeomi"] }
]

const PRIORITY_KEYTERMS = [
    "chapter", "verse", "scripture", "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy",
    "Joshua", "Judges", "Nehemiah", "Esther", "Job", "Psalms", "Proverbs", "Ecclesiastes",
    "Song of Solomon", "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea",
    "Joel", "Amos", "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai",
    "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts", "Romans",
    "Corinthians", "Galatians", "Ephesians", "Philippians", "Colossians", "Thessalonians",
    "Timothy", "Titus", "Philemon", "Hebrews", "James", "Peter", "Jude", "Revelation",
    "Melchizedek", "Nebuchadnezzar", "Zerubbabel", "Jehoshaphat", "Gethsemane", "Golgotha",
    "Capernaum", "Laodicea", "propitiation", "sanctification", "justification", "righteousness",
    "omnipotent", "parousia", "rhema", "logos", "zoe", "Shiloh", "Canaanland",
    "Rhapsody of Realities", "Oyedepo", "Adeboye", "Oyakhilome", "Hallelujah", "Amen"
]

export function sanitizeTerm(term: string): string {
    // Sherpa/cloud hotwords forbid commas (used as internal delimiter)
    return term.replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 50)
}

export function buildSpeechmaticsVocab(options?: SttEngineOptions): Array<string | LexiconEntry> {
    const seen = new Set<string>()
    const out: Array<string | LexiconEntry> = []

    const pushEntry = (entry: LexiconEntry) => {
        const key = entry.content.toLowerCase()
        if (seen.has(key)) return
        seen.add(key)
        out.push(entry)
    }

    for (const raw of [...(options?.pastorNames || []), ...(options?.customChurchTerms || [])]) {
        const clean = sanitizeTerm(raw)
        if (clean) pushEntry({ content: clean })
    }

    for (const item of BIBLICAL_PHONETIC_SEED) pushEntry(item)
    for (const book of CANONICAL_BOOKS_66) pushEntry({ content: book })
    for (const item of MINISTRY_LEXICON_ENTRIES) pushEntry(item)

    // Speechmatics limit is 20,000 items; keep well below 1,000 for instant cold start
    return out.slice(0, 1000)
}

export function buildPlainKeyterms(options?: SttEngineOptions, maxTerms = 110): string[] {
    const seen = new Set<string>()
    const result: string[] = []

    const custom = [...(options?.pastorNames || []), ...(options?.customChurchTerms || [])]
    const ministryWords = MINISTRY_LEXICON_ENTRIES.map((m) => m.content)
    for (const raw of [...custom, ...PRIORITY_KEYTERMS, ...CANONICAL_BOOKS_66, ...ministryWords]) {
        const clean = sanitizeTerm(raw)
        if (!clean) continue
        const lower = clean.toLowerCase()
        if (seen.has(lower)) continue
        seen.add(lower)
        result.push(clean)
        if (result.length >= maxTerms) break
    }
    return result
}

export function buildElevenLabsKeytermLibrary(options?: SttEngineOptions): string[] {
    return buildPlainKeyterms(options, 300)
}

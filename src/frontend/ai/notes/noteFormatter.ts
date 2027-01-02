import { uid } from "uid"
import type { SummaryNoteDocument, SummaryNoteSection } from "../../stores"
import { correctTheologicalTerms, extractScriptureCitations } from "../scripture/phoneticCorrector"

export function trimWordsTail(text: string, maxWords: number): string {
    const clean = (text || "").trim()
    if (!clean || maxWords <= 0) return clean
    const words = clean.split(/\s+/)
    return words.length > maxWords ? words.slice(-maxWords).join(" ") : clean
}

const FILLER_PREFIX_RE = /^(?:so|well|now|um+|uh+|you know|listen|amen|alright|okay)[,\s]+/i
const INLINE_FILLERS_RE = /\b(?:um+|uh+|er+|ah+|you know|sort of|kind of|i mean)\b/gi
export const POINT_BANTER_RE = /\b(?:if you believe|say (?:a )?loud amen|say amen|aloud d man|give jesus a (?:big )?hand|please be seated|turn to your neighbo?r|good morning church|good evening church|my prayers?\s+(?:is|are)\s+for\s+each\s+one(?:\s+of\s+us)?)\b/i
const POINT_PREAMBLE_RE = /^(?:(?:now[,\s]+)?(?:by way of introduction[,\s]+)?(?:it'?s|it\s+is|is)\s+important\s+to\s+note\s+that\s+|and\s+i\s+believe\s+(?:that\s+)?|the\s+good\s+news\s+for\s+somebody\s+(?:hearing\s+my\s+voice\s+)?is\s+(?:that\s+)?)/i
const MAX_SENTENCE_CACHE = 2500
const sentenceCache = new Map<string, { cleaned: string; refs: string[] }>()

const SERMON_ASR_REPAIRS: Array<[RegExp, string]> = [
    [/\bthankksgiving\b/gi, "thanksgiving"],
    [/\bthanks\s+giving\b/gi, "thanksgiving"],
    [/\bunderstand\s+undering\b/gi, "understanding"],
    [/\bondering\b/gi, "understanding"],
    [/\b(?:on\s+usual|bonusual|onusual)\s+results?\b/gi, "unusual results"],
    [/\bbonusual\b|\bonusual\b/gi, "unusual"],
    [/\bcle(?:o|a)s+ed\b/gi, "cleansed"],
    [/\bjesus\s+jes\b/gi, "Jesus"],
    [/\bget\s+team\b(?=\s+get\s+understanding|\s+understanding)/gi, "getting"],
    [/\bchristry\b/gi, "Christianity"],
    [/\bdpand\b|\bdpend\b/gi, "depend"],
    [/\b(?:dee|the)\s+power\b/gi, "the power"],
    [/\badjust?\s+edi\s+man\b|\bedi\s+man\b|\baloudy\s+man\b|\baloud\s+d\s+man\b/gi, "a loud Amen"],
    [/\bd\s+man\b/gi, "Amen"],
    [/\banswerssgiving\b|\banswers\s+giving\b/gi, "answers thanksgiving"],
    [/\bgood\s+newness\b/gi, "good news"],
    [/\bheing\s+my\s+voice\b/gi, "hearing my voice"],
    [/\bintubvation\b|\bintervion\b|\bin\s+vation\b|\biubvation\b/gi, "intervention"],
    [/\bpointints\b/gi, "points"],
    [/\bst\s+stranger\b|\bstanger\b/gi, "stranger"],
    [/\bthingsks\b/gi, "thanks"],
    [/\btking\b/gi, "thanking"],
    [/\bmaking\s+a\s+speific\s+ific\b/gi, "making a specific"],
    [/\bmidwick\s+serervices\b|\bmidwick\b/gi, "midweek services"],
    [/\boutstand\s+undering\b/gi, "outstanding"],
    [/\bdepth\s+of\s+I\s+w\s+understand\s+him\b/gi, "depth of our understanding"],
    [/\bworord\b/gi, "word"],
    [/\b(?:provides|proides)\s+forver\s+seven\b/gi, "Proverbs 4:7"],
    [/\bforver\s+(?=one|two|three|four|five|six|seven|eight|nine|ten|\d+\b)/gi, "four verse "],
    [/\bprincipath(?:\s+is\s+it\s+their\s+fault)?\b/gi, "principal thing, therefore"],
    [/\bnoises\s+wheel\b/gi, "know His will"],
    [/\bover\s+his\s+wheel\b/gi, "of His will"],
    [/\bapply\s+wheel\b/gi, "apply His will"],
    [/\bwe\s+want\s+I\s+you\s+to\b/gi, "we want you to"],
    [/\bblamed\s+for\s+the\s+Gegian\s+Cus\b/gi, "praying for the Colossians because"],
    [/\blo,\s*Aen\b/gi, "say a loud Amen"],
    [/\b(?:and\s+)?susts\s+giving\s+prayers\b/gi, "answers thanksgiving prayers"],
    [/\bnotable\s+askks\s+for\b/gi, "not even asked for"],
    [/\bmy\s+home\s+(?:shallou|shall\s+now)\s+(?:exist|exalt)\b/gi, "my horn shalt thou exalt"],
    [/\bto\s+use\s+only\s+usual\s+resorts\b|\bon\s+usual\s+res(?:orts|ults?)?\b/gi, "unusual results"],
    [/\b(?:my\s+)?eye\s+will\s+see\s+my\s+dis\s*\.?\s*ire\s+upon\s+my\s+enemies\b/gi, "my eye shall see my desire on mine enemies"],
    [/\bdesound\s+the\s+weak\s+get\b/gi, "desire of the wicked"],
    [/\bweak\s+get\s+that\s+rise\b/gi, "wicked that rise"],
    [/\b(?:lo|love)\s+and\s+kindness\b/gi, "lovingkindness"],
    [/\bfaitfulness\b/gi, "faithfulness"],
    [/\bto\s+sh(?:oe)?\s+for\s+d\b/gi, "to shew forth"],
    [/\b(?:in\s+)?gratude(?:\s+a\s+attitude)?\b/gi, "in gratitude"],
    [/\b(?:one|the|ten)\s+le(?:opard|ard)s?\b/gi, (m) => (m.toLowerCase().startsWith("ten") ? "ten lepers" : `${m.split(/\s+/)[0]} leper`)],
    [/\ble(?:opard|ard)s\b/gi, "lepers"],
    [/\ble(?:opard|ard)\b/gi, "leper"],
    [/\bwhen\s+his\s+soil\s+was\s+cleansed\b/gi, "when he saw he was cleansed"],
    [/\b(?:you|he)\s+(?:ret\s+)?tone\s+that\b/gi, "he returned"],
    [/\bret\s+tone\b|\breton\b/gi, "return"],
    [/\bgive\s+the\s+gled\s+to\s+go\b/gi, "give glory to God"],
    [/\b(?:we|were)\s+are\s+(?:denying|denied)(?:\s+(?:none|stanger|stranger))?\b/gi, "Were there not ten cleansed? Where are the nine"],
    [/\b(?:now\s+c\s+)?(?:go\s+)?your\s+feet\s+as\s+(?:has\s+)?made\s+you\s+whole\b/gi, "Your faith has made you whole"],
    [/\bcleansse\b/gi, "cleanse"],
    [/\ba\s+perfected\s+de\s+it\s+completed\b/gi, "perfected and completed"],
    [/\b(return(?:ed)?|give|giving)\s+(?:him\s+)?things\b/gi, "$1 Him thanks"],
    [/\bgiving\s+Him\s+thanks\s+that\s+things\b/gi, "giving Him thanks for things"],
    [/\bthat\s+things\s+that\s+are\b/gi, "for things that are"],
    [/\b([A-Za-z]+)\s+'\s+\1\b/gi, "$1"],
    [/\b([A-Za-z]{2,})\s+\1\b/gi, "$1"],
    [/\bnow\s+by\s+way\s+of\s+introduction\s+is\s+important\b/gi, "Now, by way of introduction, it is important"],
    [/\bthe\s+dee\s+power\b/gi, "the power"],
    [/\bmust\s+be\s+depend\b/gi, "must depend upon"],
    // KJV archaic & Pentecostal ministry proper-noun repairs (Living Faith, Christ Embassy, RCCG, etc.)
    [/\benlarge\s+my\s+course\b/gi, "enlarge my coast"],
    [/\bhappen\s+it(?=\s+(?:that|unto|to)\b)/gi, "happeneth"],
    [/\bspirit\s+of\s+adaption\b/gi, "Spirit of adoption"],
    [/\bright\s+justness\b/gi, "righteousness"],
    [/\bomni\s+potent\b/gi, "omnipotent"],
    [/\b(?:rhapsody\s+of\s+reality)\b/gi, "Rhapsody of Realities"],
    [/\b(?:canaan\s+land|canan\s+land)\b/gi, "Canaanland"],
    [/\b(?:shilo|sheilo)\b/gi, "Shiloh"],
    [/\boyedepoh\b/gi, "Oyedepo"],
    [/\boyakilome\b/gi, "Oyakhilome"],
    [/\badeboy\b/gi, "Adeboye"],
    [/\btalksgivers?\b|\btales\s+givers?\b/gi, "thanksgivers"],
    [/\baddicted\s+(?:towns\s+liver|dance\s+giver)\b/gi, "addicted thanksgiver"],
    [/\bfresh\s+(?:core|boy)\b/gi, "fresh oil"],
    [/\b(?:an\s+)?eye\s+access\b/gi, "you and I access"]
]

function repairSermonAsrRegexOnly(raw: string): string {
    let out = (raw || "").replace(/\s+/g, " ").trim()
    if (!out) return ""
    // Merge mid-sentence Parakeet punctuation mistakes where a period is followed by a lowercase continuation word (e.g. "spiritual. understanding", "dis. ire")
    out = out.replace(/\.\s+(?=[a-z])/g, " ")
    // Strip dangling leading broken ASR fragment (e.g. "N of those mysteries... the dee... res") only when followed by a clean continuation clause
    out = out.replace(/^[B-HJ-Z]\s+of\s+[^.!?]{8,95}?\b(?:res|dee)\b\s+(?=[A-Z])/, "")
    for (const [pattern, replacement] of SERMON_ASR_REPAIRS) {
        out = out.replace(pattern, replacement as string)
    }
    return out.replace(/\s+/g, " ").trim()
}

export function repairSermonAsrText(raw: string): string {
    const out = repairSermonAsrRegexOnly(raw)
    return out ? correctTheologicalTerms(out) : ""
}

function segmentUnpunctuatedClauses(text: string): Array<{ text: string; closed: boolean }> {
    const clean = (text || "").replace(/\s+/g, " ").trim()
    if (!clean) return []

    // Insert clean clause splits on long unpunctuated streaming blocks before discourse pivots
    const withSplits = clean
        .replace(
            /(?<=[a-z0-9,])\s+(?=(?:Now[,\s]+by\s+way\s+of\s+introduction|My\s+prayer(?:s)?\s+(?:is|are)|If\s+you\s+believe|After\s+this\s+service|When\s+the\s+one|Jesus\s+looked|So\s+when\s+they|Thanking\s+him|The\s+good\s+news|Point\s+(?:number\s+)?(?:\d+|one|two|three|four|five)|Firstly|Secondly|Thirdly|Finally)\b)/g,
            ". "
        )
        .replace(
            /(?<=[a-z]{3,})\s+(?=(?:When|Jesus|Now|Therefore|However|Because|Remember|So|The\s+truth|A\s+simple)\s+[a-z]{2,})/g,
            (match, offset, whole) => {
                // Split only if there hasn't been punctuation recently (>= 75 chars)
                const recentSlice = whole.slice(Math.max(0, offset - 75), offset)
                return /[.!?]/.test(recentSlice) ? match : ". "
            }
        )

    const rawMatches = withSplits.match(/[^.!?]+[.!?]?/g) || []
    return rawMatches.map((raw, idx) => {
        const trimmed = raw.trim()
        const hadTerminalPunct = /[.!?]$/.test(trimmed)
        const isLast = idx === rawMatches.length - 1
        // Only treat the final unpunctuated live tail as open unless input itself has punctuation or is complete
        const closed = hadTerminalPunct || !isLast
        return { text: trimmed, closed }
    })
}

function cleanSpokenSentence(raw: string): { cleaned: string; refs: string[] } {
    const cacheKey = raw.replace(/\s+/g, " ").trim()
    if (!cacheKey) return { cleaned: "", refs: [] }
    const hit = sentenceCache.get(cacheKey)
    if (hit) return hit

    let s = repairSermonAsrText(cacheKey)
    s = s.replace(INLINE_FILLERS_RE, " ").replace(/\s+/g, " ").trim()
    while (FILLER_PREFIX_RE.test(s) && s.split(" ").length > 7) {
        s = s.replace(FILLER_PREFIX_RE, "").trim()
    }
    let result: { cleaned: string; refs: string[] }
    if (!s) {
        result = { cleaned: "", refs: [] }
    } else {
        s = s.charAt(0).toUpperCase() + s.slice(1)
        if (!/[.!?]$/.test(s)) s += "."
        const directRefs = extractScriptureCitations(s)
        const parableRefs = detectBiblicalParablesInSentence(s)
        const refs = Array.from(new Set([...directRefs, ...parableRefs]))
        result = { cleaned: s, refs }
    }

    if (sentenceCache.size >= MAX_SENTENCE_CACHE) {
        const oldestKey = sentenceCache.keys().next().value
        if (oldestKey !== undefined) sentenceCache.delete(oldestKey)
    }
    sentenceCache.set(cacheKey, result)
    return result
}

function detectBiblicalParablesInSentence(sentence: string): string[] {
    const lower = sentence.toLowerCase()
    const refs: string[] = []
    if (/\b(?:leper|cleansed)\b/.test(lower) && /\b(?:ten|nine|stranger|glory to god|whole|returned)\b/.test(lower)) {
        if (/\b(?:made (?:you|thee) whole|faith (?:has|hath) made)\b/.test(lower)) refs.push("Luke 17:19")
        else if (/\b(?:glory to god|stranger)\b/.test(lower)) refs.push("Luke 17:18")
        else refs.push("Luke 17:17")
    }
    return refs
}

const SERMON_TOPIC_RULES: Array<{
    id: string
    topicTitle: string
    pattern: RegExp
    refs: string[]
}> = [
    {
        id: "sustainer",
        topicTitle: "God Our Sustainer & Present Help",
        pattern: /\b(?:sustain(?:er|ed|ing|s)?|present\s+help|provider|help\s+in\s+time\s+of\s+need|cast\s+(?:thy|your)\s+burden)\b/i,
        refs: ["Psalm 55:22", "Psalm 46:1", "Psalm 54:4"]
    },
    {
        id: "thanksgiving",
        topicTitle: "Understanding the Mystery of Thanksgiving",
        pattern: /\b(?:thanksgiving|give\s+(?:god\s+|him\s+)?thanks|giving\s+(?:him\s+)?thanks|gratitude|grateful|thankful)\b/i,
        refs: ["1 Thessalonians 5:18", "Psalm 100:4", "Psalm 92:1", "Philippians 4:6"]
    },
    {
        id: "ten_lepers",
        topicTitle: "The Thankful Leper & Wholeness",
        pattern: /\b(?:leper|were they not ten|cleansed|made you whole|made thee whole)\b/i,
        refs: ["Luke 17:17", "Luke 17:18", "Luke 17:19"]
    },
    {
        id: "wisdom",
        topicTitle: "Walking in Spiritual Understanding",
        pattern: /\b(?:wisdom|understanding|knowledge of his will|principal thing)\b/i,
        refs: ["Colossians 1:9", "Proverbs 4:7", "James 1:5"]
    },
    {
        id: "grace",
        topicTitle: "Saved & Empowered by Grace",
        pattern: /\b(?:grace|saved by grace|unmerited favor)\b/i,
        refs: ["Ephesians 2:8-9"]
    },
    {
        id: "faith",
        topicTitle: "Walking by Faith for Wholeness",
        pattern: /\b(?:faith without works|walk by faith|substance of things hoped|thy faith|your faith has made)\b/i,
        refs: ["Hebrews 11:1", "Hebrews 11:6", "Luke 17:19"]
    },
    {
        id: "purpose",
        topicTitle: "God's Purpose & Intervention",
        pattern: /\b(?:all things work together|for good|called according to his purpose|steps in to do|intervention)\b/i,
        refs: ["Romans 8:28", "Jeremiah 29:11"]
    },
    {
        id: "fear",
        topicTitle: "Courage Over Fear",
        pattern: /\b(?:fear not|do not be afraid|do not fear|spirit of fear)\b/i,
        refs: ["Isaiah 41:10", "2 Timothy 1:7"]
    },
    {
        id: "peace",
        topicTitle: "Prayer, Thanksgiving & God's Peace",
        pattern: /\b(?:peace of god|anxious for nothing|do not be anxious)\b/i,
        refs: ["Philippians 4:6-7"]
    },
    {
        id: "shepherd",
        topicTitle: "The Lord Our Shepherd",
        pattern: /\b(?:shepherd|lack nothing|green pastures|shadow of death)\b/i,
        refs: ["Psalm 23:1-4"]
    },
    {
        id: "victory",
        topicTitle: "More Than Conquerors in Christ",
        pattern: /\b(?:greater is he|overcome|more than conquerors)\b/i,
        refs: ["Romans 8:37", "1 John 4:4"]
    },
    {
        id: "renewal",
        topicTitle: "Renewing of the Mind",
        pattern: /\b(?:renewing of your mind|transformed)\b/i,
        refs: ["Romans 12:2"]
    },
    {
        id: "love",
        topicTitle: "The Love of God",
        pattern: /\b(?:love one another|god so loved)\b/i,
        refs: ["John 3:16"]
    }
]

const SERMON_TOPIC_GLOBAL_RULES = SERMON_TOPIC_RULES.map((rule) => ({
    ...rule,
    globalPattern: new RegExp(rule.pattern.source, "gi")
}))

function detectSermonThemeInsights(fullText: string): {
    titleTopic: string | null
    thematicRefs: string[]
} {
    let bestTopic: { title: string; hits: number } | null = null
    const thematicRefs: string[] = []

    for (const rule of SERMON_TOPIC_GLOBAL_RULES) {
        const matches = fullText.match(rule.globalPattern)
        if (!matches?.length) continue
        if (matches.length >= 2 || rule.id === "ten_lepers") {
            for (const r of rule.refs) {
                if (!thematicRefs.includes(r)) thematicRefs.push(r)
            }
        }
        if (!bestTopic || matches.length > bestTopic.hits) {
            bestTopic = { title: rule.topicTitle, hits: matches.length }
        }
    }

    return {
        titleTopic: bestTopic && bestTopic.hits >= 2 ? bestTopic.title : null,
        thematicRefs: thematicRefs.slice(0, 5)
    }
}

function attachSentenceThematicRefs(sentence: string, existingRefs: string[]): string[] {
    if (existingRefs.length) return existingRefs
    for (const rule of SERMON_TOPIC_RULES) {
        if (rule.pattern.test(sentence)) return [rule.refs[0]]
    }
    return []
}

function isQualityTeachingPoint(sentence: string, isClosed: boolean): boolean {
    if (!isClosed) return false
    if (POINT_BANTER_RE.test(sentence)) return false
    // Reject dangling CTC single-letter glitches inside sentence (" d ", " c ") or broken cut endings ("dis.", "res.")
    if (/\s[b-hj-z]\s/i.test(sentence) || /\b(?:dis|res|dee)\.?$/i.test(sentence)) return false
    const words = sentence.split(/\s+/).filter(Boolean)
    if (words.length < 8 || words.length > 26) return false
    // Reject vague opening pronoun-only or broken verb-less leads
    if (/^(?:He|She|It|They|Ire|Use|Ines|Because are)\b/i.test(sentence) && words.length < 11) return false
    return true
}

function polishExtractedPointText(sentence: string): string {
    let clean = sentence.replace(POINT_PREAMBLE_RE, "").trim()
    clean = clean.replace(/^[,\s]+/, "").trim()
    if (!clean) return ""
    clean = clean.charAt(0).toUpperCase() + clean.slice(1)
    if (!/[.!?]$/.test(clean)) clean += "."
    return clean
}

const TRAILING_STOP_WORDS_RE = /\s+(?:of|to|in|for|the|a|an|and|or|but|with|by|at|on|from|that|is|are|was|were|as|be|who|your|our|my|his|her)$/i

function cleanHeadingSnippet(raw: string, maxWords = 7): string {
    let words = raw
        .replace(/[^\w\s'-]/g, "")
        .split(/\s+/)
        .filter((w) => w.length > 1)
        .slice(0, maxWords)
    let snippet = words.join(" ").trim()
    while (TRAILING_STOP_WORDS_RE.test(snippet) && snippet.split(/\s+/).length > 2) {
        snippet = snippet.replace(TRAILING_STOP_WORDS_RE, "").trim()
    }
    return snippet ? snippet.charAt(0).toUpperCase() + snippet.slice(1) : ""
}

function deriveSectionHeading(sentences: string[], index: number, refs: string[] = []): { heading: string; subheading: string } {
    const first = sentences[0] || ""
    const cueMatch = first.match(/\b(?:point (?:number )?(?:one|two|three|four|five|\d+)|firstly|secondly|thirdly|finally)[:,\s-]+([^.!?]+)/i)
    if (cueMatch?.[1]) {
        const clean = cleanHeadingSnippet(cueMatch[1], 7)
        if (clean) {
            return {
                heading: `${index + 1}. ${clean}`,
                subheading: refs.length ? refs.slice(0, 2).join(" · ") : "Core Sermon Teaching"
            }
        }
    }

    const joined = sentences.join(" ")
    if (/\b(?:leper|ten cleansed|glory to god|whole)\b/i.test(joined)) {
        return { heading: `${index + 1}. Biblical Example: The Grateful Leper`, subheading: "Luke 17:15-19 Illustration" }
    }
    if (/\b(?:by way of introduction|mystery of (?:the )?(?:kingdom|thanksgiving))\b/i.test(joined)) {
        return { heading: `${index + 1}. The Mystery of Thanksgiving`, subheading: "Foundational Principle" }
    }
    if (/\b(?:remind him|remaining to be done|steps in|best days)\b/i.test(joined)) {
        return { heading: `${index + 1}. Gratitude Activates Divine Completion`, subheading: "Key Explanation & Application" }
    }
    if (/\b(?:sustain(?:er|ed|ing|s)?|present\s+help|provider)\b/i.test(joined)) {
        return { heading: `${index + 1}. God Our Sustainer & Present Help`, subheading: refs.length ? refs.slice(0, 2).join(" · ") : "Psalm 55:22 · Psalm 46:1" }
    }

    // Prefer clean explicit scripture heading over awkward mid-clause word snippets
    if (refs.length) {
        return {
            heading: `${index + 1}. ${refs[0]}`,
            subheading: sentences.length > 1 ? "Scripture & Application" : "Scripture Focus"
        }
    }

    for (const rule of SERMON_TOPIC_RULES) {
        if (rule.pattern.test(joined)) {
            return {
                heading: `${index + 1}. ${rule.topicTitle}`,
                subheading: "Key Teaching"
            }
        }
    }

    const snippet = cleanHeadingSnippet(first, 7)
    return {
        heading: snippet ? `${index + 1}. ${snippet}` : `Section ${index + 1}`,
        subheading: sentences.length > 1 ? "Key Explanation & Application" : "Sermon Point"
    }
}

/**
 * Deterministic textbook-style English formatter used automatically when no LLM provider is active
 * or if an online LLM call is unavailable.
 */
export function formatTranscriptAsTextbookNote(rawTranscript: string, opts?: { existingTitle?: string | null }): SummaryNoteDocument {
    const clean = (rawTranscript || "").replace(/\s+/g, " ").trim()
    const words = clean ? clean.split(/\s+/) : []
    // Run fast regex-only repairs before clause splitting so phonetic/BCV correction runs ONCE per cached sentence instead of twice across the whole 50k buffer.
    const preSegmented = repairSermonAsrRegexOnly(clean)
    const clauses = segmentUnpunctuatedClauses(preSegmented)
    const parsedSentences = clauses
        .map((c) => ({ ...cleanSpokenSentence(c.text), closed: c.closed }))
        .filter((entry) => entry.cleaned.split(/\s+/).length >= 3)
    const sentences = parsedSentences.map((entry) => entry.cleaned)

    if (!sentences.length) {
        return {
            title: "Sermon Study Notes",
            subtitle: "Waiting for spoken sentences to structure into notes.",
            updatedAt: Date.now(),
            sourceWords: words.length,
            mode: "local",
            sections: []
        }
    }

    const themeInsights = detectSermonThemeInsights(sentences.join(" "))
    const sections: SummaryNoteSection[] = []
    const extractedPoints: Array<{ text: string; scriptures?: string[] }> = []

    // Group naturally by point cues, new explicit scripture citations, or up to 4 sentences per section
    const groups: Array<typeof parsedSentences> = []
    let currentGroup: typeof parsedSentences = []
    let currentGroupHasRef = false
    const POINT_CUE_RE = /\b(?:point (?:number )?(?:one|two|three|four|five|\d+)|firstly|secondly|thirdly|finally)\b/i

    for (const entry of parsedSentences) {
        const startsNewPoint = POINT_CUE_RE.test(entry.cleaned)
        const introducesNewRef = entry.refs.length > 0 && currentGroupHasRef
        if (currentGroup.length > 0 && (startsNewPoint || introducesNewRef || currentGroup.length >= 4)) {
            groups.push(currentGroup)
            currentGroup = []
            currentGroupHasRef = false
        }
        currentGroup.push(entry)
        if (entry.refs.length > 0) currentGroupHasRef = true
    }
    if (currentGroup.length > 0) groups.push(currentGroup)

    for (const entryGroup of groups) {
        const group = entryGroup.map((e) => e.cleaned)
        const bullets: string[] = []
        const paragraphs: string[] = []

        for (const entry of entryGroup) {
            const s = entry.cleaned
            const wordLen = s.split(/\s+/).length
            const polished = polishExtractedPointText(s)

            // Never duplicate the same sentence across BOTH bullets AND paragraphs
            if (!POINT_BANTER_RE.test(s) && wordLen <= 22 && bullets.length < 3) {
                bullets.push(polished)
            } else {
                paragraphs.push(s)
            }

            if (isQualityTeachingPoint(polished, entry.closed)) {
                const pointRefs = attachSentenceThematicRefs(polished, entry.refs)
                extractedPoints.push({
                    text: polished,
                    scriptures: pointRefs.length ? pointRefs : undefined
                })
            }
        }
        const directGroupRefs = Array.from(new Set(entryGroup.flatMap((e) => e.refs)))
        const sectionRefs = directGroupRefs.length
            ? directGroupRefs
            : attachSentenceThematicRefs(group.join(" "), [])
        const { heading, subheading } = deriveSectionHeading(group, sections.length, directGroupRefs)

        sections.push({
            id: uid(5),
            heading,
            subheading,
            bullets: bullets.length ? bullets : undefined,
            paragraphs,
            scriptures: sectionRefs.length ? sectionRefs : undefined
        })
    }

    const firstHeadingWords = sections[0]?.heading.replace(/^\d+\.\s*/, "") || "Message Overview"
    const allSectionRefs = Array.from(new Set(sections.flatMap((s) => s.scriptures || [])))
    const combinedSuggestedRefs = Array.from(new Set([...allSectionRefs, ...themeInsights.thematicRefs])).slice(0, 5)
    const preservedTitle = opts?.existingTitle?.trim()
    const hasStableTitle = Boolean(preservedTitle && preservedTitle !== "Sermon Study Notes" && !/^Study Notes:/i.test(preservedTitle))
    const displayTitle = hasStableTitle ? preservedTitle! : (themeInsights.titleTopic || firstHeadingWords)
    const subtitle = extractedPoints[0]?.text || undefined

    return {
        title: displayTitle,
        anchorScripture: combinedSuggestedRefs[0],
        subtitle,
        updatedAt: Date.now(),
        sourceWords: words.length,
        mode: "local",
        sections,
        points: extractedPoints.length ? extractedPoints.slice(0, 6) : undefined,
        suggestedScriptures: combinedSuggestedRefs.length ? combinedSuggestedRefs : undefined
    }
}

export function noteSectionToPlainText(section: SummaryNoteSection): string {
    const parts = [section.heading]
    if (section.subheading) parts.push(section.subheading)
    if (section.verseQuotes?.length) {
        for (const vq of section.verseQuotes) {
            parts.push(`${vq.ref}: "${vq.text}"`)
        }
    }
    if (section.bullets?.length) {
        parts.push("", ...section.bullets.map((b) => `- ${b}`))
    }
    parts.push("", ...section.paragraphs.map((p) => p))
    if (section.scriptures?.length) parts.push("", `Scriptures: ${section.scriptures.join(", ")}`)
    return parts.join("\n")
}

export function noteDocumentToPlainText(doc: SummaryNoteDocument): string {
    const lines = [doc.title]
    if (doc.seriesFocus) lines.push(doc.seriesFocus)
    if (doc.anchorScripture) lines.push(`Anchor Scripture: ${doc.anchorScripture}`)
    if (doc.subtitle) lines.push(doc.subtitle)
    lines.push("")
    for (const sec of doc.sections) {
        lines.push(noteSectionToPlainText(sec), "")
    }
    if (doc.closingDeclaration) lines.push(`Declaration: ${doc.closingDeclaration}`)
    return lines.join("\n").trim()
}

function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Converts structured WSF teaching notes & embedded Bible quotes into clean semantic HTML for Tiptap v2. */
export function noteDocumentToHtml(doc: SummaryNoteDocument): string {
    const parts: string[] = [`<h1>${escapeHtml(doc.title || "Sermon Study Notes")}</h1>`]
    if (doc.seriesFocus || doc.anchorScripture) {
        const metaPieces = [doc.seriesFocus ? `<strong>${escapeHtml(doc.seriesFocus)}</strong>` : "", doc.anchorScripture ? `<em>— ${escapeHtml(doc.anchorScripture)}</em>` : ""].filter(Boolean)
        parts.push(`<p>${metaPieces.join(" ")}</p>`)
    }
    if (doc.subtitle) {
        parts.push(`<p><em>${escapeHtml(doc.subtitle)}</em></p>`)
    }
    for (const sec of doc.sections) {
        const hasRefsInHeading = sec.scriptures?.some((r) => sec.heading.toLowerCase().includes(r.toLowerCase()))
        const headingText = sec.scriptures?.length && !hasRefsInHeading ? `${sec.heading} — ${sec.scriptures.join(" / ")}` : sec.heading
        parts.push(`<h2>${escapeHtml(headingText)}</h2>`)
        if (sec.subheading) parts.push(`<h3>${escapeHtml(sec.subheading)}</h3>`)

        if (sec.verseQuotes?.length) {
            for (const vq of sec.verseQuotes) {
                parts.push(`<blockquote><p><em><strong>${escapeHtml(vq.ref)}</strong> ${escapeHtml(vq.text)}</em></p></blockquote>`)
            }
        }

        if (sec.bullets?.length) {
            parts.push(`<ul>${sec.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`)
        }

        for (const p of sec.paragraphs) {
            parts.push(`<p>${escapeHtml(p)}</p>`)
        }

        const quotedRefs = new Set((sec.verseQuotes || []).map((q) => q.ref.toLowerCase()))
        const unquoted = (sec.scriptures || []).filter((r) => !quotedRefs.has(r.toLowerCase()))
        if (unquoted.length && !sec.verseQuotes?.length) {
            parts.push(`<ul><li><strong>Supporting Scriptures:</strong> ${unquoted.map(escapeHtml).join(", ")}</li></ul>`)
        }
    }
    if (doc.closingDeclaration) {
        parts.push(`<blockquote><p><strong>Declaration:</strong> <em>${escapeHtml(doc.closingDeclaration)}</em></p></blockquote>`)
    }
    return parts.join("")
}

const PROMPT_LEAK_RE =
    /\b(?:section or point heading|include inline ref if tied to a passage|main sermon or lesson heading|optional prophetic focus|optional primary anchor|concise 1-2 sentence overview|concise teaching bullet point|concise slide-ready sermon takeaway|prophetic declaration or closing blessing|point topic|takeaway point from transcript|concise teaching takeaway from the transcript|brief one-sentence overview of what the preacher actually taught|clear explanation from the transcript)\b/i

const GROUNDING_STOPWORDS = new Set([
    "about", "above", "after", "again", "against", "among", "another", "because", "before", "being",
    "between", "central", "christ", "christian", "christianity", "could", "declared", "declaration",
    "does", "doing", "every", "everything", "explanation", "faith", "figure", "first", "good",
    "great", "have", "having", "jesus", "key", "kingdom", "lord", "main", "might", "more", "most",
    "name", "note", "notes", "other", "overview", "people", "point", "representing", "right",
    "scripture", "section", "sermon", "should", "since", "some", "something", "source", "study",
    "such", "teaching", "that", "their", "them", "then", "there", "these", "they", "thing", "things",
    "this", "those", "through", "ultimate", "under", "very", "what", "when", "where", "which",
    "while", "with", "within", "word", "world", "would", "your"
])

function extractContentStems(text: string): Set<string> {
    const tokens = (text || "")
        .toLowerCase()
        .replace(/[^a-z\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !GROUNDING_STOPWORDS.has(w))
    return new Set(tokens.map((w) => w.slice(0, 5)))
}

function hasRepetitionLoop(text: string): boolean {
    const words = (text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(Boolean)
    if (words.length < 15) return false

    const counts = new Map<string, number>()
    for (let i = 0; i <= words.length - 5; i++) {
        const gram = words.slice(i, i + 5).join(" ")
        const next = (counts.get(gram) || 0) + 1
        if (next >= 3) return true
        counts.set(gram, next)
    }
    return false
}

export function dedupeConsecutiveTranscriptLines(text: string): string {
    const raw = (text || "").trim()
    if (!raw) return ""
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const dedupedLines: string[] = []
    let prevNorm = ""
    for (const line of lines) {
        const norm = line.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
        if (norm && norm === prevNorm) continue
        prevNorm = norm
        dedupedLines.push(line)
    }
    const joined = dedupedLines.join(" ")
    // Also collapse repeated adjacent identical sentences on single-line streams
    const sentences = joined.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [joined]
    const out: string[] = []
    let prevSentNorm = ""
    for (const sent of sentences) {
        const cleanSent = sent.trim()
        if (!cleanSent) continue
        const norm = cleanSent.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
        if (norm && norm === prevSentNorm && norm.split(" ").length >= 3) continue
        prevSentNorm = norm
        out.push(cleanSent)
    }
    return out.join(" ").replace(/\s+/g, " ").trim()
}

function normalizeScriptureList(sources: string[]): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const src of sources) {
        if (!src) continue
        for (const ref of extractScriptureCitations(src)) {
            const key = ref.toLowerCase()
            if (!seen.has(key)) {
                seen.add(key)
                out.push(ref)
            }
        }
    }
    return out
}

const PROMPT_TAG_POINT_RE = /^\[?\s*(?:live transcript|current notes|formatting guidance)\s*\]?$/i

function scriptureChapterKey(ref: string): string {
    return ref.toLowerCase().replace(/:\d+(?:-\d+)?$/, "").trim()
}

const GENERIC_SECTION_HEADING_RE = /^(?:\d+\.\s*)?(?:executive\s+summary|summary|introduction|overview|conclusion|key\s+point|main\s+point|point\s+\d+|section\s+\d+)$/i
const BARE_SCRIPTURE_HEADING_RE = /^(?:\d+\.\s*)?(?:[1-3]\s+)?[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?\s+\d{1,3}\s*:\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?$/i

export function sanitizeLlmNoteDocument(doc: SummaryNoteDocument, transcriptText?: string): SummaryNoteDocument {
    const hasTranscript = typeof transcriptText === "string" && transcriptText.trim().length > 0
    const allowedRefs = hasTranscript
        ? normalizeScriptureList([transcriptText!, ...detectBiblicalParablesInSentence(transcriptText!)])
        : []
    const allowedChapters = new Set(allowedRefs.map(scriptureChapterKey))
    const allowedByChapter = new Map<string, string[]>()
    for (const ref of allowedRefs) {
        const ch = scriptureChapterKey(ref)
        const list = allowedByChapter.get(ch) || []
        list.push(ref)
        allowedByChapter.set(ch, list)
    }

    const filterGroundedScriptures = (refs: string[]): string[] => {
        if (!hasTranscript) return refs
        const out: string[] = []
        const seen = new Set<string>()
        const pushUnique = (r: string) => {
            const k = r.toLowerCase()
            if (!seen.has(k)) {
                seen.add(k)
                out.push(r)
            }
        }
        for (const ref of refs) {
            const chKey = scriptureChapterKey(ref)
            if (!allowedChapters.has(chKey)) continue
            // Reject fabricated whole-chapter ranges like "Isaiah 29:1-24" when transcript only cited specific verses
            const rangeMatch = ref.match(/:(\d+)\s*[-–—]\s*(\d+)$/)
            if (rangeMatch) {
                const vStart = Number(rangeMatch[1])
                const vEnd = Number(rangeMatch[2])
                const chapterAllowed = allowedByChapter.get(chKey) || []
                const exactSpoken = chapterAllowed.some((a) => a.toLowerCase() === ref.toLowerCase())
                if (!exactSpoken && vEnd - vStart >= 5) {
                    chapterAllowed.forEach(pushUnique)
                    continue
                }
            }
            pushUnique(ref)
        }
        return out
    }

    const anchorRaw = doc.anchorScripture ? extractScriptureCitations(doc.anchorScripture) : []
    const anchorGrounded = filterGroundedScriptures(anchorRaw)
    const anchorScripture = anchorGrounded.length ? anchorGrounded[0] : undefined

    const sections = (doc.sections || []).map((s, idx) => {
        const seenPara = new Set<string>()
        const paragraphs: string[] = []
        for (const rawP of s.paragraphs || []) {
            const p = rawP.replace(/^(?:heading|subheading|bullet|buller|paragraph)\s*:\s*/i, "").trim()
            if (!p) continue
            const key = p.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
            if (!key || seenPara.has(key)) continue
            seenPara.add(key)
            paragraphs.push(p)
        }

        const seenBullet = new Set<string>()
        const bullets: string[] = []
        for (const rawB of s.bullets || []) {
            const b = rawB.trim()
            if (!b) continue
            if (b.split(/\s+/).filter(Boolean).length < 4) continue
            if (POINT_BANTER_RE.test(b)) continue
            const key = b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
            if (!key || seenBullet.has(key) || seenPara.has(key)) continue
            seenBullet.add(key)
            bullets.push(b)
        }

        const scriptures = filterGroundedScriptures(
            normalizeScriptureList([
                ...(s.scriptures || []),
                s.heading || "",
                ...paragraphs,
                ...bullets
            ])
        )

        let heading = (s.heading || "").trim()
        if (!heading || GENERIC_SECTION_HEADING_RE.test(heading) || BARE_SCRIPTURE_HEADING_RE.test(heading)) {
            const candidateSource = s.subheading || bullets[0] || paragraphs[0] || ""
            const derived = cleanHeadingSnippet(candidateSource, 7)
            heading = derived ? `${idx + 1}. ${derived}` : `Teaching Point ${idx + 1}`
        }

        return {
            ...s,
            heading,
            paragraphs,
            bullets: bullets.length ? bullets : undefined,
            scriptures: scriptures.length ? scriptures : undefined
        }
    }).filter((s) => s.heading?.trim() && (s.paragraphs.length > 0 || (s.bullets && s.bullets.length > 0)))

    // Recover any explicit transcript citations that a compact model omitted from every section
    if (hasTranscript && allowedRefs.length && sections.length) {
        const coveredChapters = new Set<string>()
        for (const s of sections) {
            for (const r of s.scriptures || []) coveredChapters.add(scriptureChapterKey(r))
        }
        for (const ref of allowedRefs) {
            const key = scriptureChapterKey(ref)
            if (coveredChapters.has(key)) continue
            coveredChapters.add(key)
            const target = sections.find((s) => {
                const hay = [s.heading, ...(s.bullets || []), ...s.paragraphs].join(" ").toLowerCase()
                return hay.includes(key)
            }) || sections[0]
            target.scriptures = [...(target.scriptures || []), ref]
        }
    }

    const seenPoints = new Set<string>()
    const points = (doc.points || [])
        .map((p) => {
            let text = (p.text || "").trim()
            if (text.length < 6 || POINT_BANTER_RE.test(text)) return null
            if (PROMPT_TAG_POINT_RE.test(text) || /^\[[^\]]+\]$/.test(text)) return null
            if (text.length > 240) {
                const firstSent = text.match(/^.{18,220}?[.!?](?:\s|$)/)?.[0]?.trim()
                if (firstSent) {
                    text = firstSent
                } else {
                    const cut = text.slice(0, 220)
                    const lastSpace = cut.lastIndexOf(" ")
                    text = `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}...`
                }
            }
            if (text.split(/\s+/).filter(Boolean).length < 4) return null

            const withoutRefs = extractScriptureCitations(text)
                .reduce((acc, ref) => acc.replace(new RegExp(ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " "), text)
                .replace(/[^a-zA-Z\s]/g, " ")
                .trim()
            if (withoutRefs.split(/\s+/).filter((w) => w.length >= 2).length < 3) return null

            const key = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
            if (!key || seenPoints.has(key)) return null
            seenPoints.add(key)
            const refs = filterGroundedScriptures(normalizeScriptureList(p.scriptures?.length ? p.scriptures : [text]))
            return {
                text,
                scriptures: refs.length ? refs : undefined
            }
        })
        .filter((p): p is { text: string; scriptures: string[] | undefined } => Boolean(p))

    let finalTitle = (doc.title || "").trim()
    if (!finalTitle || GENERIC_SECTION_HEADING_RE.test(finalTitle) || /^sermon\s+study\s+notes$/i.test(finalTitle)) {
        const fallbackTitle = cleanHeadingSnippet(doc.subtitle || sections[0]?.heading?.replace(/^\d+\.\s*/, "") || "", 8)
        finalTitle = fallbackTitle || "Sermon Study Notes"
    }

    return {
        ...doc,
        title: finalTitle,
        anchorScripture,
        sections,
        points: points.length ? points : undefined
    }
}

export function diagnoseLlmNoteDocument(doc: SummaryNoteDocument, transcriptText: string): { valid: boolean; reason?: string } {
    if (!doc?.title?.trim() || !Array.isArray(doc.sections) || !doc.sections.length) {
        return { valid: false, reason: "empty_title_or_sections" }
    }

    const allStrings: string[] = [
        doc.title,
        doc.seriesFocus || "",
        doc.subtitle || "",
        doc.closingDeclaration || "",
        ...doc.sections.flatMap((s) => [s.heading || "", s.subheading || "", ...(s.bullets || []), ...(s.paragraphs || [])]),
        ...(doc.points || []).map((p) => p.text || "")
    ].filter(Boolean)

    const combined = allStrings.join(" ")
    if (PROMPT_LEAK_RE.test(combined)) return { valid: false, reason: "prompt_leak" }
    for (const s of allStrings) {
        if (hasRepetitionLoop(s)) return { valid: false, reason: "repetition_loop" }
    }
    for (const sec of doc.sections) {
        if (hasRepetitionLoop((sec.paragraphs || []).join(" "))) return { valid: false, reason: "repetition_loop" }
    }

    const txWords = (transcriptText || "").trim().split(/\s+/).filter(Boolean)
    if (txWords.length >= 12) {
        const txStems = extractContentStems(transcriptText)
        const outStems = extractContentStems(combined)
        if (txStems.size >= 4 && outStems.size >= 3) {
            let shared = 0
            for (const s of outStems) {
                if (txStems.has(s)) shared++
            }
            const overlapRatio = shared / outStems.size
            if (shared < 3 || (outStems.size >= 8 && overlapRatio < 0.15)) {
                return { valid: false, reason: `low_grounding(shared=${shared}/${outStems.size}, ratio=${Math.round(overlapRatio * 100)}%)` }
            }
        }
    }

    return { valid: true }
}

/**
 * Validates that an LLM summary note (especially from compact 0.5B-1B models) actually summarizes
 * the transcript rather than leaking prompt schema examples, looping phrases, or inventing generic essays.
 */
export function isValidLlmNoteDocument(doc: SummaryNoteDocument, transcriptText: string): boolean {
    return diagnoseLlmNoteDocument(doc, transcriptText).valid
}

const KEY_THEMES_TO_SCRIPTURES: Array<{ pattern: RegExp; ref: string }> = SERMON_TOPIC_RULES.map((rule) => ({
    pattern: rule.pattern,
    ref: rule.refs[0]
}))

const COMPLETE_CLAUSE_END_RE = /[.!?]$/

/**
 * Deterministic 5-Rule Sermon Point Polisher & Scripture Enricher:
 * 1. Correct spelling/grammar without changing original meaning.
 * 2. Add relevant Bible scriptures wherever missing.
 * 3. Complete unfinished sentences cleanly.
 * 4. Preserve already-complete entries (changing only actual spelling/grammar slips).
 * 5. Keep original arrangement and ordering quickly.
 */
export function polishSermonPointEntries(entries: string[]): Array<{ rawText: string; polishedText: string; scriptures: string[] }> {
    return entries
        .map((raw) => raw.trim())
        .filter(Boolean)
        .map((rawText) => {
            const leadMatch = rawText.match(/^(\d+[.)]\s*|[-*•]\s*)/)
            const prefix = leadMatch ? leadMatch[1] : ""
            let body = prefix ? rawText.slice(prefix.length).trim() : rawText

            // Rule 1: Fix common spelling/ASR typos while preserving meaning
            body = correctTheologicalTerms(body).replace(/\bi\b/g, "I").replace(/\s{2,}/g, " ").trim()
            if (body) body = body.charAt(0).toUpperCase() + body.slice(1)

            // Rule 2: Extract explicit scriptures OR attach thematic scripture when missing
            let scriptures = extractScriptureCitations(body)
            if (!scriptures.length) {
                for (const mapping of KEY_THEMES_TO_SCRIPTURES) {
                    if (mapping.pattern.test(body)) {
                        scriptures.push(mapping.ref)
                        break
                    }
                }
            }

            // Rule 3 & 4: Complete unfinished fragment without mutating already-complete entries
            const words = body.split(/\s+/).filter(Boolean)
            const isIncomplete = !COMPLETE_CLAUSE_END_RE.test(body) || /\b(?:and|but|or|because|so|that|for|with|to|in|of|the|a|an)$/i.test(body)
            if (isIncomplete) {
                if (/\b(?:and|but|or|because|so|that|for|with|to|in|of)$/i.test(body)) {
                    body = `${body} fulfill God's purpose.`
                } else if (words.length <= 4 && !COMPLETE_CLAUSE_END_RE.test(body)) {
                    body = `Walk daily in ${body.charAt(0).toLowerCase() + body.slice(1)}.`
                } else if (!COMPLETE_CLAUSE_END_RE.test(body)) {
                    body = `${body}.`
                }
            }

            return {
                rawText,
                polishedText: `${prefix}${body}`,
                scriptures
            }
        })
}

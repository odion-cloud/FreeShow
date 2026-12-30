import type { DrawerTabIds } from "../../../types/Tabs"

export type SuperSmartReflexCommand =
    | { kind: "clear_all"; dedupKey: string }
    | { kind: "clear_slide"; dedupKey: string }
    | { kind: "next_slide"; dedupKey: string }
    | { kind: "prev_slide"; dedupKey: string }
    | { kind: "goto_group"; groupLabel: string; dedupKey: string }
    | { kind: "open_show"; query: string; playFirstSlide: boolean; dedupKey: string }
    | { kind: "open_tab"; tab: DrawerTabIds | "notes"; label: string; dedupKey: string }
    | { kind: "record_point"; projectLive: boolean; dedupKey: string }
    | { kind: "timer_control"; action: "start" | "stop" | "reset"; dedupKey: string }

export interface ShowCandidate {
    id: string
    name: string
}

export interface LyricSlideCandidate {
    index: number
    group: string
    text: string
}

const STOP_WORDS = new Set([
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "has", "have", "he",
    "her", "his", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "she", "so", "that",
    "the", "their", "them", "there", "these", "they", "this", "to", "us", "was", "we", "were",
    "what", "when", "where", "which", "who", "will", "with", "you", "your"
])

function normalizeTokens(text: string): string[] {
    return (text || "")
        .toLowerCase()
        .replace(/['’`]/g, "")
        .replace(/[^a-z0-9\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
}

const CLEAR_ALL_RE = /\b(?:clear\s+(?:the\s+)?(?:all|screen|everything|output|projection)|black\s*out(?:\s+the\s+screen)?|blank\s+(?:the\s+)?screen|take\s+(?:it|that)\s+off(?:\s+the\s+screen)?)\b/i
const CLEAR_SLIDE_RE = /\b(?:clear\s+(?:the\s+)?(?:slide|scripture|verse|lyrics|text)|hide\s+(?:the\s+)?(?:scripture|verse|lyrics|slide))\b/i
const NEXT_SLIDE_RE = /\b(?:next\s+slide|advance\s+(?:the\s+)?slide|go\s+to\s+(?:the\s+)?next\s+slide)\b/i
const PREV_SLIDE_RE = /\b(?:previous\s+slide|last\s+slide|go\s+back\s+(?:a\s+|one\s+)?slide|back\s+one\s+slide)\b/i
const GROUP_JUMP_RE = /\b(?:go\s+to|jump\s+to|back\s+to|sing|take\s+(?:us\s+)?to|play)\s+(?:the\s+)?(pre[-\s]?chorus|chorus|bridge|intro|outro|ending|tag|vamp|refrain|interlude|verse\s*(?:one|two|three|four|five|six|\d+))\b/i
const OPEN_SHOW_RE = /\b(?:open|play|put\s+up|pull\s+up|bring\s+up|switch\s+to|load|start)\s+(?:the\s+)?(?:song|show|hymn|lyrics(?:\s+for|\s+to)?)\s+(?:called\s+|titled\s+)?([A-Za-z0-9][A-Za-z0-9\s'’-]{2,48})/i
const OPEN_TAB_RE = /\b(?:open|go\s+to|switch\s+to|show\s+(?:me\s+)?)\s*(?:the\s+)?(scripture|bible|shows?|lyrics|media|overlays?|templates?|notes?|sermon\s+notes?)\s*(?:tab|panel|drawer|page)?\b/i
export const RECORD_POINT_RE = /\b(?:put\s+(?:that|this)\s+point\s+on\s+screen|project\s+(?:that|this)\s+point|display\s+(?:that|this)\s+point|save\s+(?:that|this)\s+(?:sermon\s+)?point|record\s+(?:that|this)\s+point|add\s+(?:that|this)\s+to\s+notes)\b/i

const SPOKEN_GROUP_NUMBERS: Record<string, string> = {
    one: "1",
    two: "2",
    three: "3",
    four: "4",
    five: "5",
    six: "6"
}

function normalizeGroupLabel(raw: string): string {
    const clean = raw.trim().replace(/\s+/g, " ")
    const verseMatch = clean.match(/^verse\s*(one|two|three|four|five|six|\d+)$/i)
    if (verseMatch) {
        const num = SPOKEN_GROUP_NUMBERS[verseMatch[1].toLowerCase()] || verseMatch[1]
        return `Verse ${num}`
    }
    if (/^pre[-\s]?chorus$/i.test(clean)) return "Pre-Chorus"
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase()
}

/**
 * Pure zero-model local reflex parser (<1 ms, $0 / 100% offline — inspired by DeskDive & Freefall).
 * Maps explicit operator/pastor spoken cues straight to FreeShow actions without hitting any paid API.
 */
export function parseSuperSmartReflex(rawText: string): SuperSmartReflexCommand | null {
    const clean = (rawText || "").replace(/\s+/g, " ").trim()
    if (clean.length < 7) return null

    if (CLEAR_ALL_RE.test(clean)) {
        return { kind: "clear_all", dedupKey: "clear_all" }
    }
    if (CLEAR_SLIDE_RE.test(clean)) {
        return { kind: "clear_slide", dedupKey: "clear_slide" }
    }
    if (NEXT_SLIDE_RE.test(clean)) {
        return { kind: "next_slide", dedupKey: "next_slide" }
    }
    if (PREV_SLIDE_RE.test(clean)) {
        return { kind: "prev_slide", dedupKey: "prev_slide" }
    }

    const groupMatch = clean.match(GROUP_JUMP_RE)
    if (groupMatch?.[1]) {
        const label = normalizeGroupLabel(groupMatch[1])
        return { kind: "goto_group", groupLabel: label, dedupKey: `goto_group:${label.toLowerCase()}` }
    }

    const showMatch = clean.match(OPEN_SHOW_RE)
    if (showMatch?.[1]) {
        const query = showMatch[1]
            .replace(/\b(?:please|now|right\s+now|for\s+us|on\s+screen|on\s+the\s+screen)\b.*$/i, "")
            .replace(/[.,!?]+$/, "")
            .trim()
        if (query.length >= 3) {
            const playFirstSlide = /\b(?:play|put\s+up|pull\s+up|bring\s+up|start)\b/i.test(clean)
            return { kind: "open_show", query, playFirstSlide, dedupKey: `open_show:${query.toLowerCase()}` }
        }
    }

    if (RECORD_POINT_RE.test(clean)) {
        const projectLive = /\b(?:put|project|display)\b/i.test(clean)
        return { kind: "record_point", projectLive, dedupKey: `record_point:${projectLive ? "live" : "save"}` }
    }

    if (/\b(?:start|begin|resume)\s+(?:the\s+)?(?:timer|countdown)\b/i.test(clean)) {
        return { kind: "timer_control", action: "start", dedupKey: "timer:start" }
    }
    if (/\b(?:stop|pause)\s+(?:the\s+)?(?:timer|countdown)\b/i.test(clean)) {
        return { kind: "timer_control", action: "stop", dedupKey: "timer:stop" }
    }
    if (/\breset\s+(?:the\s+)?(?:timer|countdown)\b/i.test(clean)) {
        return { kind: "timer_control", action: "reset", dedupKey: "timer:reset" }
    }

    const tabMatch = clean.match(OPEN_TAB_RE)
    if (tabMatch?.[1]) {
        const target = tabMatch[1].toLowerCase()
        const hasExplicitTabNoun = /\b(?:tab|panel|drawer|page|sermon\s+notes?)\b/i.test(clean) || /^go\s+to\s+(?:the\s+)?(?:scripture|bible|shows?|lyrics|notes?)/i.test(clean)
        if (hasExplicitTabNoun) {
            if (target === "scripture" || target === "bible") return { kind: "open_tab", tab: "scripture", label: "Scripture Tab", dedupKey: "tab:scripture" }
            if (target.startsWith("show") || target === "lyrics") return { kind: "open_tab", tab: "shows", label: "Shows & Lyrics Tab", dedupKey: "tab:shows" }
            if (target === "media") return { kind: "open_tab", tab: "media", label: "Media Tab", dedupKey: "tab:media" }
            if (target.startsWith("overlay")) return { kind: "open_tab", tab: "overlays", label: "Overlays Tab", dedupKey: "tab:overlays" }
            if (target.startsWith("template")) return { kind: "open_tab", tab: "templates", label: "Templates Tab", dedupKey: "tab:templates" }
            if (target.includes("note")) return { kind: "open_tab", tab: "notes", label: "Summary Notes", dedupKey: "tab:notes" }
        }
    }

    return null
}

/**
 * Fast local fuzzy matcher for FreeShow Show/Song titles (zero network, <1 ms even over 2,000 songs).
 */
export function findBestShowMatch(query: string, candidates: ShowCandidate[]): { show: ShowCandidate; score: number } | null {
    const qTokens = normalizeTokens(query)
    if (!qTokens.length) return null
    const qJoined = qTokens.join(" ")

    let best: { show: ShowCandidate; score: number } | null = null
    for (const candidate of candidates) {
        const cTokens = normalizeTokens(candidate.name)
        if (!cTokens.length) continue
        const cJoined = cTokens.join(" ")

        if (cJoined === qJoined) return { show: candidate, score: 1.0 }
        let score = 0
        if (cJoined.includes(qJoined)) {
            score = 0.86 + Math.min(0.12, (qJoined.length / Math.max(1, cJoined.length)) * 0.12)
        } else if (qJoined.includes(cJoined) && cTokens.length >= 2) {
            score = 0.84
        } else {
            const cSet = new Set(cTokens)
            let matched = 0
            for (const t of qTokens) {
                if (cSet.has(t) || cTokens.some((ct) => ct.length >= 4 && t.length >= 4 && (ct.startsWith(t) || t.startsWith(ct)))) {
                    matched++
                }
            }
            const recall = matched / qTokens.length
            const precision = matched / cTokens.length
            score = recall * 0.68 + precision * 0.32
        }

        if (score >= 0.62 && (!best || score > best.score)) {
            best = { show: candidate, score }
        }
    }

    return best
}

/**
 * Matches spoken/sung lyrics against slides of the currently active Show so Super Smart
 * automatically follows worship lyrics in real time (<1 ms, 100% local).
 */
export function matchActiveShowLyricSlide(
    spokenText: string,
    slides: LyricSlideCandidate[],
    currentSlideIndex: number
): { index: number; group: string; score: number; matchedWords: number } | null {
    const spokenTokens = normalizeTokens(spokenText).filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    if (spokenTokens.length < 3 || !slides.length) return null

    const recentWindow = spokenTokens.slice(-14)
    const spokenSet = new Set(recentWindow)

    let best: { index: number; group: string; score: number; matchedWords: number } | null = null
    for (const slide of slides) {
        if (slide.index === currentSlideIndex) continue
        const slideTokens = normalizeTokens(slide.text).filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
        if (slideTokens.length < 3) continue
        const uniqueSlide = Array.from(new Set(slideTokens))

        let matched = 0
        for (const w of uniqueSlide) {
            if (spokenSet.has(w)) matched++
        }
        if (matched < 4) continue

        const slideCoverage = matched / Math.min(uniqueSlide.length, 10)
        const proximityBonus = slide.index === currentSlideIndex + 1 ? 0.1 : slide.index === currentSlideIndex + 2 ? 0.05 : 0
        const score = Math.min(1, slideCoverage + proximityBonus)
        if (slideCoverage >= 0.58 && (!best || score > best.score)) {
            best = { index: slide.index, group: slide.group, score, matchedWords: matched }
        }
    }

    return best
}

import { get } from "svelte/store"
import type { MatchResult } from "../../../types/ai/Ai"
import { keysToID } from "../../components/helpers/array"
import { ai, drawerTabsData, scriptures } from "../../stores"
import { getShortBibleName } from "../../components/drawer/bible/scripture"

interface Candidate {
    id: string
    name: string
    alias: string
    isShort: boolean
}

const VERSION_CONTEXT_CUE_RE = /\b(?:version|translation|edition|bible|switch\s+to|change\s+to|give\s+(?:me|us)(?:\s+(?:that|it))?(?:\s+in)?|show\s+(?:me|us)(?:\s+(?:that|it))?(?:\s+in)?|use\s+(?:the\s+)?|read\s+(?:from|in)\s+(?:the\s+)?|pull\s+up\s+(?:in\s+)?|open\s+(?:in\s+)?|from\s+the|in\s+the)\b/i

function stripParenthesizedHashId(raw: string): string {
    return raw.replace(/\s*\([a-f0-9]{6,}\)\s*$/i, "").trim()
}

export function detectBibleVersionSync(textChunk: string, scripturesMap?: Record<string, any>, activeOverrideId?: string): MatchResult | null {
    if (!textChunk) return null

    const storeScriptures = scripturesMap ?? get(scriptures)
    const scripturesList = keysToID(storeScriptures).filter((a) => !a.api && !a.collection)
    if (!scripturesList.length) return null

    const candidates = scripturesList.flatMap(buildCandidates).sort((a, b) => b.alias.length - a.alias.length)

    const aiSelectedBible = get(ai)?.bibleId
    const activeSubTab = get(drawerTabsData)?.scripture?.activeSubTab
    const activeBibleId =
        activeOverrideId ||
        (aiSelectedBible && storeScriptures[aiSelectedBible] ? aiSelectedBible : undefined) ||
        (activeSubTab && storeScriptures[activeSubTab]?.collection?.versions?.[0]) ||
        activeSubTab

    for (const candidate of candidates) {
        const aliasWords = candidate.alias.split(/\s+/).filter(Boolean)
        const pattern = aliasWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")
        const match = new RegExp(`\\b${pattern}\\b`, "i").exec(textChunk)
        if (!match) continue

        if (candidate.isShort || aliasWords.length < 2) {
            const start = Math.max(0, match.index - 45)
            const end = Math.min(textChunk.length, match.index + match[0].length + 35)
            if (!VERSION_CONTEXT_CUE_RE.test(textChunk.slice(start, end))) continue
        }

        if (candidate.id === activeBibleId) return null

        const scriptureData = storeScriptures[candidate.id]
        const rawDisplay = scriptureData?.customName || scriptureData?.name || candidate.name
        const displayName = stripParenthesizedHashId(rawDisplay) || rawDisplay

        return {
            type: "scripture_version",
            content: displayName,
            confidence: candidate.isShort ? 85 : 95,
            scriptureTranslation: candidate.id,
            scriptureIsNewTranslation: true
        }
    }

    return null
}

export async function detectBibleVersion(textChunk: string, isCancelled?: () => boolean): Promise<MatchResult | null> {
    if (!textChunk || isCancelled?.()) return null
    return detectBibleVersionSync(textChunk)
}

/// HELPERS ///

const splitCompound = (str: string): string =>
    str
        .replace(/([a-z])([A-Z])|([A-Z]+)([A-Z][a-z])|([a-zA-Z])(\d)|(\d)([a-zA-Z])/g, "$1$3$5$7 $2$4$6$8")
        .replace(/[_\-.]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()

function buildCandidates(scripture: any): Candidate[] {
    const candidates: Candidate[] = []
    const addedAliases = new Set<string>()

    const addAlias = (alias?: string, isShort = false) => {
        if (!alias) return
        const clean = stripParenthesizedHashId(alias).trim()
        const key = clean.toLowerCase()
        if (clean.length < 2 || addedAliases.has(key)) return

        addedAliases.add(key)
        candidates.push({
            id: scripture.id,
            name: stripParenthesizedHashId(scripture.customName || scripture.name || ""),
            alias: clean,
            isShort
        })
    }

    // Never index raw internal hash IDs (`scripture.id` like "487340871a1") as spoken words
    const rawNames = [scripture.name, scripture.customName].filter(Boolean) as string[]

    for (const raw of rawNames) {
        const cleanedRaw = stripParenthesizedHashId(raw)
        addAlias(cleanedRaw)

        const withoutTrailingParen = cleanedRaw.replace(/\s*\([^)]+\)\s*$/, "").trim()
        if (withoutTrailingParen && withoutTrailingParen !== cleanedRaw) addAlias(withoutTrailingParen)

        const withoutVersionSuffix = (withoutTrailingParen || cleanedRaw)
            .replace(/\s+(?:version|translation|edition|bible)\s*$/i, "")
            .trim()
        if (withoutVersionSuffix && withoutVersionSuffix.split(/\s+/).length >= 2) {
            addAlias(withoutVersionSuffix, false)
        }

        const spaced = splitCompound(cleanedRaw)
        if (spaced !== cleanedRaw) {
            addAlias(spaced)
            const spacedNoSuffix = spaced.replace(/\s*\([^)]+\)\s*$/, "").replace(/\s+(?:version|translation|edition|bible)\s*$/i, "").trim()
            if (spacedNoSuffix && spacedNoSuffix.split(/\s+/).length >= 2) addAlias(spacedNoSuffix, false)
        }

        for (const name of [cleanedRaw, spaced]) {
            const shortName = getShortBibleName(name)
            if (shortName && shortName.length >= 2) addAlias(shortName, true)
        }

        const parenMatch = cleanedRaw.match(/\(([^)]+)\)/)?.[1]?.trim()
        if (parenMatch && parenMatch.length >= 2 && !/^[a-f0-9]{6,}$/i.test(parenMatch)) {
            addAlias(parenMatch, parenMatch.length <= 5)
            const shortInside = getShortBibleName(parenMatch)
            if (shortInside && shortInside.length >= 2) addAlias(shortInside, true)
        }
    }

    return candidates
}

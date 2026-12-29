import { doubleMetaphone } from "double-metaphone"
import type { BibleCacheData } from "./BibleCacheManager"

export interface FuzzyVocabMatch {
    wordId: number
    word: string
    weight: number
    score: number
}

interface VocabFuzzyIndex {
    phoneticBuckets: Map<string, number[]>
    phoneticDeletes: Map<string, number[]>
    symspellDeletes: Map<string, number[]>
    vocabMeta: Array<{ p: string; s: string; skeleton: string } | null>
    queryCache: Map<string, FuzzyVocabMatch | null>
}

const MAX_QUERY_CACHE = 1024
const SYMSPELL_PREFIX_LEN = 7
const MIN_WORD_LEN = 4
const MIN_INDEX_IDF = 0.65

const indexByCache = new WeakMap<BibleCacheData, VocabFuzzyIndex>()

const INITIAL_EQUIV: Record<string, string> = {
    ph: "f",
    kn: "n",
    gn: "n",
    pn: "n",
    ps: "s",
    wr: "r",
    wh: "w"
}

function initialGroup(word: string): string {
    if (!word) return ""
    const two = word.slice(0, 2)
    if (INITIAL_EQUIV[two]) return INITIAL_EQUIV[two]
    const ch = word[0]
    if (ch === "c" || ch === "k" || ch === "q") return "k"
    if (ch === "j" || ch === "g") return "g"
    if (ch === "f" || ch === "v") return "f"
    if (ch === "s" || ch === "z" || ch === "c") return "s"
    return ch
}

function consonantSkeleton(word: string): string {
    if (!word) return ""
    const cleaned = word
        .toLowerCase()
        .replace(/ph/g, "f")
        .replace(/ck/g, "k")
        .replace(/qu/g, "kw")
        .replace(/([a-z])\1+/g, "$1")
    // Keep leading character + normalized consonants so articulatory swaps ("weakget" -> "wkt", "wicked" -> "wkt") align
    let out = cleaned[0] || ""
    for (let i = 1; i < cleaned.length; i++) {
        const c = cleaned[i]
        if ("aeiouwyh".includes(c)) continue
        if (c === "d") out += "t"
        else if (c === "g") out += "k"
        else if (c === "v") out += "f"
        else if (c === "z") out += "s"
        else if (c === "c" || c === "q") out += "k"
        else if (c === "b") out += "p"
        else out += c
    }
    return out
}

function pushBucket(map: Map<string, number[]>, key: string, wordId: number): void {
    if (!key) return
    let arr = map.get(key)
    if (!arr) {
        arr = [wordId]
        map.set(key, arr)
    } else if (arr[arr.length - 1] !== wordId) {
        arr.push(wordId)
    }
}

function buildOneDeletes(key: string): string[] {
    if (key.length <= 2) return []
    const out: string[] = []
    for (let i = 0; i < key.length; i++) {
        out.push(key.slice(0, i) + key.slice(i + 1))
    }
    return out
}

function buildSymSpellDeletes(term: string, maxDist: number): string[] {
    const prefix = term.length > SYMSPELL_PREFIX_LEN ? term.slice(0, SYMSPELL_PREFIX_LEN) : term
    const deletes = new Set<string>([prefix])
    const queue: Array<[string, number]> = [[prefix, 0]]

    while (queue.length > 0) {
        const [cur, dist] = queue.shift()!
        if (dist >= maxDist || cur.length <= 2) continue
        for (let i = 0; i < cur.length; i++) {
            const del = cur.slice(0, i) + cur.slice(i + 1)
            if (!deletes.has(del)) {
                deletes.add(del)
                if (dist + 1 < maxDist) queue.push([del, dist + 1])
            }
        }
    }
    return Array.from(deletes)
}

function levenshtein(a: string, b: string): number {
    const m = a.length
    const n = b.length
    if (m === 0) return n
    if (n === 0) return m
    const prev = new Uint16Array(n + 1)
    const curr = new Uint16Array(n + 1)
    for (let j = 0; j <= n; j++) prev[j] = j
    for (let i = 1; i <= m; i++) {
        curr[0] = i
        const ai = a.charCodeAt(i - 1)
        for (let j = 1; j <= n; j++) {
            const cost = ai === b.charCodeAt(j - 1) ? 0 : 1
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
        }
        prev.set(curr)
    }
    return prev[n]
}

function similarityRatio(a: string, b: string): number {
    const maxLen = Math.max(a.length, b.length)
    if (maxLen === 0) return 1
    return 1 - levenshtein(a, b) / maxLen
}

/**
 * Builds or retrieves the per-Bible-cache automatic Double Metaphone + SymSpell (d<=2)
 * vocabulary index covering every high-value word across all ~31,102 verses.
 */
export function getOrBuildVocabFuzzyIndex(cacheData: BibleCacheData): VocabFuzzyIndex {
    const existing = indexByCache.get(cacheData)
    if (existing) return existing

    const vocabSize = cacheData.vocabPool.length
    const phoneticBuckets = new Map<string, number[]>()
    const phoneticDeletes = new Map<string, number[]>()
    const symspellDeletes = new Map<string, number[]>()
    const vocabMeta: VocabFuzzyIndex["vocabMeta"] = new Array(vocabSize).fill(null)

    for (let wordId = 0; wordId < vocabSize; wordId++) {
        const word = cacheData.vocabPool[wordId]
        if (!word || word.length < MIN_WORD_LEN) continue
        const idf = cacheData.wordIdf[wordId] || 0
        if (idf < MIN_INDEX_IDF) continue

        const [p, s] = doubleMetaphone(word)
        const skeleton = consonantSkeleton(word)
        vocabMeta[wordId] = { p, s, skeleton }

        if (p) {
            pushBucket(phoneticBuckets, p, wordId)
            if (p.length >= 4) {
                for (const del of buildOneDeletes(p)) pushBucket(phoneticDeletes, del, wordId)
            }
        }
        if (s && s !== p) {
            pushBucket(phoneticBuckets, s, wordId)
            if (s.length >= 4) {
                for (const del of buildOneDeletes(s)) pushBucket(phoneticDeletes, del, wordId)
            }
        }

        const symDist = word.length >= 5 ? 2 : 1
        for (const del of buildSymSpellDeletes(word, symDist)) {
            pushBucket(symspellDeletes, del, wordId)
        }
    }

    const built: VocabFuzzyIndex = {
        phoneticBuckets,
        phoneticDeletes,
        symspellDeletes,
        vocabMeta,
        queryCache: new Map()
    }
    indexByCache.set(cacheData, built)
    return built
}

function collectCandidateIds(query: string, qp: string, qs: string, index: VocabFuzzyIndex): Set<number> {
    const candidates = new Set<number>()
    const addBucket = (bucket: number[] | undefined) => {
        if (!bucket) return
        for (let i = 0; i < bucket.length; i++) candidates.add(bucket[i])
    }

    if (qp) {
        addBucket(index.phoneticBuckets.get(qp))
        addBucket(index.phoneticDeletes.get(qp))
        if (qp.length >= 4) {
            for (const del of buildOneDeletes(qp)) {
                addBucket(index.phoneticBuckets.get(del))
                addBucket(index.phoneticDeletes.get(del))
            }
        }
    }
    if (qs && qs !== qp) {
        addBucket(index.phoneticBuckets.get(qs))
        addBucket(index.phoneticDeletes.get(qs))
    }

    const symDist = query.length >= 5 ? 2 : 1
    for (const del of buildSymSpellDeletes(query, symDist)) {
        addBucket(index.symspellDeletes.get(del))
    }
    return candidates
}

function scoreSingleQuery(query: string, cacheData: BibleCacheData, index: VocabFuzzyIndex, minThreshold: number): FuzzyVocabMatch | null {
    if (query.length < MIN_WORD_LEN || !/^[a-z]+$/.test(query)) return null

    const [qp, qs] = doubleMetaphone(query)
    const qSkel = consonantSkeleton(query)
    const qInit = initialGroup(query)
    const candidates = collectCandidateIds(query, qp, qs, index)
    if (candidates.size === 0) return null

    let best: FuzzyVocabMatch | null = null

    for (const wordId of candidates) {
        const cand = cacheData.vocabPool[wordId]
        const meta = index.vocabMeta[wordId]
        if (!cand || !meta) continue

        // Require compatible leading sound/letter unless edit distance is very small on longer words
        const sameInitial = initialGroup(cand) === qInit || cand[0] === query[0]
        const lengthDiff = Math.abs(cand.length - query.length)
        if (!sameInitial && lengthDiff > 1) continue
        if (lengthDiff > Math.max(3, Math.floor(Math.max(cand.length, query.length) * 0.4))) continue

        const exactPhonetic = (qp && (meta.p === qp || meta.s === qp)) || (qs && (meta.p === qs || meta.s === qs))
        const skelSim = similarityRatio(qSkel, meta.skeleton)
        const charSim = similarityRatio(query, cand)
        const phoneticSim = meta.p && qp ? similarityRatio(qp, meta.p) : 0

        if (!sameInitial && charSim < 0.72) continue

        let score = charSim * 0.45 + skelSim * 0.35 + phoneticSim * 0.2
        if (exactPhonetic) score = Math.max(score, 0.84 + charSim * 0.1)
        else if (qSkel === meta.skeleton && qSkel.length >= 3 && phoneticSim >= 0.72) score = Math.max(score, 0.76 + charSim * 0.15)

        if (score < minThreshold) continue

        // Favor genuinely informative Bible terms subtly when scores tie closely
        const idf = cacheData.wordIdf[wordId] || 0
        const rankedScore = score + Math.min(0.03, idf * 0.004)
        if (!best || rankedScore > best.score) {
            const weight = Math.min(0.92, Math.max(0.55, score))
            best = { wordId, word: cand, weight, score: rankedScore }
        }
    }

    return best
}

/**
 * Resolves a spoken/ASR-distorted OOV token (or accidental 2-token ASR split like "weak get" -> "wicked")
 * against the entire loaded Bible vocabulary without needing manual per-verse regex rules.
 */
export function lookupFuzzyVocabMatch(
    token: string,
    nextToken: string | null,
    cacheData: BibleCacheData,
    allowSplitJoin = true
): (FuzzyVocabMatch & { consumedTwo?: boolean }) | null {
    const clean = token.toLowerCase().trim()
    const cleanNext = nextToken ? nextToken.toLowerCase().trim() : ""
    const index = getOrBuildVocabFuzzyIndex(cacheData)

    const singleCacheKey = `1:${clean}`
    let singleMatch = index.queryCache.get(singleCacheKey)
    if (singleMatch === undefined) {
        singleMatch = scoreSingleQuery(clean, cacheData, index, 0.71)
        if (index.queryCache.size >= MAX_QUERY_CACHE) index.queryCache.clear()
        index.queryCache.set(singleCacheKey, singleMatch)
    }

    if (allowSplitJoin && clean && cleanNext && /^[a-z]+$/.test(clean) && /^[a-z]+$/.test(cleanNext)) {
        const joined = `${clean}${cleanNext}`
        if (joined.length >= 5) {
            const exactJoinedId = cacheData.vocabToIdMap.get(joined)
            if (exactJoinedId !== undefined && (cacheData.wordIdf[exactJoinedId] || 0) >= MIN_INDEX_IDF) {
                return {
                    wordId: exactJoinedId,
                    word: cacheData.vocabPool[exactJoinedId],
                    weight: 0.94,
                    score: 0.99,
                    consumedTwo: true
                }
            }

            const pairCacheKey = `2:${joined}`
            let pairMatch = index.queryCache.get(pairCacheKey)
            if (pairMatch === undefined) {
                pairMatch = scoreSingleQuery(joined, cacheData, index, 0.73)
                if (index.queryCache.size >= MAX_QUERY_CACHE) index.queryCache.clear()
                index.queryCache.set(pairCacheKey, pairMatch)
            }

            if (pairMatch && (!singleMatch || pairMatch.score > singleMatch.score + 0.04)) {
                return { ...pairMatch, consumedTwo: true }
            }
        }
    }

    return singleMatch ? { ...singleMatch, consumedTwo: false } : null
}

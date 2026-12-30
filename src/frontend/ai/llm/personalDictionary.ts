/**
 * Zero-LLM Levenshtein-guarded personal dictionary repair (<1 ms, pure TS).
 * Inspired by pfrankov/instant-stt's `spellLike()` and edit-distance guards.
 */
function editDistance(a: string, b: string, maxEdits: number): number {
    if (Math.abs(a.length - b.length) > maxEdits) return maxEdits + 1
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
        const row = [i]
        let rowMin = i
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            const v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
            row.push(v)
            if (v < rowMin) rowMin = v
        }
        if (rowMin > maxEdits) return maxEdits + 1
        prev = row
    }
    return prev[b.length]
}

function spellLike(observed: string, canonical: string): string {
    if (!observed || !canonical) return canonical
    if (observed.length >= 2 && observed === observed.toUpperCase()) return canonical.toUpperCase()
    return canonical
}

export function applyPersonalDictionary(text: string, terms: string[]): string {
    if (!text || !terms?.length) return text
    const cleanTerms = terms.map((t) => t.trim()).filter((t) => t.length >= 4)
    if (!cleanTerms.length) return text

    let out = text
    const singleTerms: Array<{ raw: string; lower: string; maxEdits: number }> = []
    for (const term of cleanTerms) {
        if (/\s/.test(term)) {
            const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
            out = out.replace(new RegExp(`\\b${escaped}\\b`, "gi"), (m) => spellLike(m, term))
        } else {
            singleTerms.push({
                raw: term,
                lower: term.toLowerCase(),
                maxEdits: Math.min(2, Math.floor(term.length / 2.5))
            })
        }
    }
    if (!singleTerms.length) return out

    return out.replace(/\b([A-Za-z]{4,})\b/g, (word) => {
        const low = word.toLowerCase()
        for (const t of singleTerms) {
            if (low === t.lower) return spellLike(word, t.raw)
            if (Math.abs(low.length - t.lower.length) > t.maxEdits) continue
            if (low[0] !== t.lower[0]) continue
            if (editDistance(low, t.lower, t.maxEdits) <= t.maxEdits) {
                return spellLike(word, t.raw)
            }
        }
        return word
    })
}


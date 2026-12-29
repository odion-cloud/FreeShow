import path from "node:path"
import Database from "better-sqlite3"

export interface FtsVerseInput {
    bookNum: number
    bookName: string
    chapter: number
    verse: number
    text: string
}

export interface FtsSearchHit {
    ref: string
    bookName: string
    chapter: number
    verse: number
    score: number
    confidence: number
    isExactPhrase: boolean
}

const RRF_K = 60.0
const PHRASE_PRIORITY_BASE = 10.0

// Keep theological quantifiers & negations out of stopword pruning (Rhema 3-tier BM25 pattern)
const KEEP_TOKENS = new Set(["not", "no", "nor", "never", "all", "every", "none", "shall", "will", "who", "whom", "whose", "unto"])
const DROP_FILLERS = new Set([
    "the", "and", "that", "this", "with", "from", "for", "are", "was", "were", "have", "has",
    "had", "but", "his", "her", "their", "our", "your", "you", "they", "them", "him", "into",
    "onto", "upon", "about", "what", "when", "where", "how", "then", "now", "well", "okay", "like"
])
// Ultra-common biblical/sermon narrative words that appear in hundreds of verses and cannot trigger standalone content matches
const GENERIC_SERMON_TOKENS = new Set([
    "said", "say", "says", "saying", "told", "tell", "came", "come", "cometh", "went", "going",
    "look", "looked", "saw", "see", "seen", "one", "two", "three", "god", "lord", "jesus",
    "christ", "word", "words", "give", "gave", "given", "good", "great", "make", "made",
    "take", "took", "done", "thing", "things", "been", "being", "time", "day", "days",
    "know", "knew", "people", "way", "ways", "there", "here", "after", "before", "because"
])

let sharedDb: Database.Database | null = null
let sharedDbPath = ""

function resolveDefaultDbPath(): string {
    try {
        const { app } = require("electron")
        if (app && typeof app.getPath === "function") {
            return path.join(app.getPath("userData"), "ai_bible_index.sqlite")
        }
    } catch {}
    return ":memory:"
}

function getDb(dbPath?: string): Database.Database {
    const target = dbPath || resolveDefaultDbPath()
    if (sharedDb && sharedDbPath === target) return sharedDb
    if (sharedDb) {
        try { sharedDb.close() } catch {}
    }

    const db = new Database(target)
    db.pragma("journal_mode = WAL")
    db.pragma("synchronous = NORMAL")
    db.exec(`
        CREATE TABLE IF NOT EXISTS bible_meta (
            bible_id TEXT PRIMARY KEY,
            verse_count INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS verses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            bible_id TEXT NOT NULL,
            book_num INTEGER NOT NULL,
            book_name TEXT NOT NULL,
            chapter INTEGER NOT NULL,
            verse INTEGER NOT NULL,
            text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_verses_bible ON verses(bible_id, book_num, chapter, verse);
        CREATE VIRTUAL TABLE IF NOT EXISTS verses_fts USING fts5(
            text,
            content='verses',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TRIGGER IF NOT EXISTS verses_ai AFTER INSERT ON verses BEGIN
            INSERT INTO verses_fts(rowid, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS verses_ad AFTER DELETE ON verses BEGIN
            INSERT INTO verses_fts(verses_fts, rowid, text) VALUES('delete', old.id, old.text);
        END;
    `)
    sharedDb = db
    sharedDbPath = target
    return db
}

export function indexBibleForFts(bibleId: string, verses: FtsVerseInput[], dbPath?: string): { indexed: boolean; count: number } {
    if (!bibleId || !verses?.length) return { indexed: false, count: 0 }
    const db = getDb(dbPath)

    const existing = db.prepare("SELECT verse_count FROM bible_meta WHERE bible_id = ?").get(bibleId) as { verse_count: number } | undefined
    if (existing && existing.verse_count === verses.length) {
        return { indexed: false, count: existing.verse_count }
    }

    const delVerses = db.prepare("DELETE FROM verses WHERE bible_id = ?")
    const insertVerse = db.prepare(
        "INSERT INTO verses (bible_id, book_num, book_name, chapter, verse, text) VALUES (?, ?, ?, ?, ?, ?)"
    )
    const upsertMeta = db.prepare(
        "INSERT INTO bible_meta (bible_id, verse_count, updated_at) VALUES (?, ?, ?) ON CONFLICT(bible_id) DO UPDATE SET verse_count = excluded.verse_count, updated_at = excluded.updated_at"
    )

    const run = db.transaction((rows: FtsVerseInput[]) => {
        delVerses.run(bibleId)
        for (const r of rows) {
            insertVerse.run(bibleId, r.bookNum, r.bookName, r.chapter, r.verse, (r.text || "").trim())
        }
        upsertMeta.run(bibleId, rows.length, Date.now())
    })

    run(verses)
    return { indexed: true, count: verses.length }
}

function tokenizeFtsQuery(raw: string): string[] {
    return (raw || "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !DROP_FILLERS.has(t) && (t.length >= 3 || KEEP_TOKENS.has(t)))
}

export function fuseBm25Rrf(
    bm25Hits: Array<{ ref: string; bookName: string; chapter: number; verse: number; rank: number; isExactPhrase: boolean; isOrFallback?: boolean }>,
    contextBook?: string,
    contextChapter?: number
): FtsSearchHit[] {
    const agg = new Map<string, FtsSearchHit & { orOnly: boolean }>()
    const ctxBookLow = contextBook?.trim().toLowerCase()

    for (const hit of bm25Hits) {
        const rrf = (1.0 / (RRF_K + hit.rank + 1)) * (hit.isOrFallback ? 0.42 : 1.0)
        const base = hit.isExactPhrase ? PHRASE_PRIORITY_BASE : 0
        const proxBook = ctxBookLow && hit.bookName.toLowerCase() === ctxBookLow ? (hit.isOrFallback ? 0.01 : 0.03) : 0
        const proxChap = proxBook > 0 && contextChapter === hit.chapter ? (hit.isOrFallback ? 0.008 : 0.02) : 0
        const addScore = base + rrf + proxBook + proxChap

        const cur = agg.get(hit.ref)
        if (cur) {
            cur.score += addScore
            cur.isExactPhrase = cur.isExactPhrase || hit.isExactPhrase
            cur.orOnly = cur.orOnly && !!hit.isOrFallback
        } else {
            agg.set(hit.ref, {
                ref: hit.ref,
                bookName: hit.bookName,
                chapter: hit.chapter,
                verse: hit.verse,
                score: addScore,
                confidence: 0,
                isExactPhrase: hit.isExactPhrase,
                orOnly: !!hit.isOrFallback
            })
        }
    }

    const results = Array.from(agg.values()).sort((a, b) => b.score - a.score)
    for (const r of results) {
        if (r.isExactPhrase) {
            r.confidence = 94
        } else if (r.orOnly) {
            // Tier 3 OR paraphrases remain Queue-only (never >= 80 auto-present on "highest")
            r.confidence = Math.min(77, Math.max(58, Math.round(58 + r.score * 480)))
        } else {
            r.confidence = Math.min(86, Math.max(58, Math.round(58 + r.score * 580)))
        }
    }
    return results.map(({ orOnly: _orOnly, ...rest }) => rest)
}

/**
 * Off-UI-thread 3-Tier SQLite FTS5 BM25 search + Reciprocal Rank Fusion (<10ms across all languages).
 */
export function queryBibleFts(
    bibleId: string,
    rawQuery: string,
    opts?: { contextBook?: string; contextChapter?: number; limit?: number; dbPath?: string }
): FtsSearchHit[] {
    if (!bibleId || !rawQuery) return []
    const db = getDb(opts?.dbPath)
    const tokens = tokenizeFtsQuery(rawQuery)
    if (tokens.length < 2) return []

    const distinctQueryTokens = Array.from(new Set(tokens.slice(-8)))
    const specificQueryTokens = distinctQueryTokens.filter((t) => t.length >= 4 && !GENERIC_SERMON_TOKENS.has(t) && !KEEP_TOKENS.has(t))
    const ctxBookLow = opts?.contextBook?.trim().toLowerCase()

    const limit = Math.min(20, Math.max(1, opts?.limit ?? 8))
    const stmt = db.prepare(`
        SELECT v.book_name AS bookName, v.chapter AS chapter, v.verse AS verse, v.text AS text, bm25(verses_fts) AS bmScore
        FROM verses_fts
        JOIN verses v ON v.id = verses_fts.rowid
        WHERE verses_fts MATCH ? AND v.bible_id = ?
        ORDER BY bm25(verses_fts)
        LIMIT ?
    `)

    const collected: Array<{ ref: string; bookName: string; chapter: number; verse: number; rank: number; isExactPhrase: boolean; isOrFallback?: boolean }> = []
    const safeRun = (matchExpr: string, isExactPhrase: boolean, isOrFallback = false) => {
        try {
            const rows = stmt.all(matchExpr, bibleId, limit) as Array<{ bookName: string; chapter: number; verse: number; text: string; bmScore: number }>
            rows.forEach((row, idx) => {
                if (!isExactPhrase) {
                    const verseWords = new Set(
                        (row.text || "")
                            .toLowerCase()
                            .replace(/[^\p{L}\p{N}\s]/gu, " ")
                            .split(/\s+/)
                            .filter(Boolean)
                    )
                    const matchedTotal = distinctQueryTokens.filter((t) => verseWords.has(t)).length
                    const matchedSpecific = specificQueryTokens.filter((t) => verseWords.has(t)).length
                    const sameCtxBook = !!ctxBookLow && row.bookName.toLowerCase() === ctxBookLow

                    if (isOrFallback) {
                        const overlapRatio = distinctQueryTokens.length > 0 ? matchedTotal / distinctQueryTokens.length : 0
                        if (matchedTotal < 4 || matchedSpecific < 2 || overlapRatio < 0.45) return
                    } else {
                        const minSpecific = sameCtxBook ? 1 : 2
                        if (matchedTotal < 3 || matchedSpecific < minSpecific) return
                    }
                }
                collected.push({
                    ref: `${row.bookName} ${row.chapter}:${row.verse}`,
                    bookName: row.bookName,
                    chapter: row.chapter,
                    verse: row.verse,
                    rank: idx,
                    isExactPhrase,
                    isOrFallback
                })
            })
        } catch {}
    }

    // Tier 1: Exact verbatim contiguous phrase (only when containing >= 1 non-generic word so filler phrases never match)
    const rawPhraseTokens = (rawQuery || "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((t) => /^[\p{L}\p{N}]+$/u.test(t))
    if (rawPhraseTokens.length >= 4) {
        const phraseTokens = rawPhraseTokens.slice(-6)
        if (phraseTokens.some((t) => t.length >= 4 && !DROP_FILLERS.has(t) && !GENERIC_SERMON_TOKENS.has(t))) {
            safeRun(`"${phraseTokens.join(" ")}"`, true)
        }
    }

    // Tier 2: Strict AND preserving negations & quantifiers
    const andTokens = Array.from(new Set(tokens.slice(-7)))
    if (andTokens.length >= 3 && specificQueryTokens.length >= 1) {
        safeRun(andTokens.join(" AND "), false)
    }

    // Tier 3: Relaxed OR paraphrase matching ONLY when >= 3 specific tokens exist and verified by overlap guard
    if (collected.length < 3 && specificQueryTokens.length >= 3) {
        safeRun(specificQueryTokens.join(" OR "), false, true)
    }

    if (!collected.length) return []
    return fuseBm25Rrf(collected, opts?.contextBook, opts?.contextChapter).slice(0, limit)
}

import type { AudioHealthMetrics } from "../../../types/ai/AiSettings"

export const SAMPLE_RATE = 16000

export type SttScene = "speech" | "music_mixed" | "worship" | "crowd_reaction" | "prayer"

export interface TranscriberSegment {
    text: string
    startMs: number
    endMs: number
    language?: string
    music?: boolean
    crowdReaction?: boolean
    prayer?: boolean
    utteranceEnd?: boolean
    confidence?: number // 0-100, how sure the engine was of these words (streaming engine only)
    glue?: boolean // continues the previous segment's last word: a comma or a plural that arrived after it settled
    lowRms?: boolean // true when captured segment energy is very quiet (e.g., breath / speaker bleed)
}

export interface TranscriptionDriver {
    start(): Promise<void | boolean>
    stop(): Promise<void | boolean>
    pause?(): void
    resume?(): void
    flush?(): void
    pushAudio(buffer: Uint8Array): void | boolean
    getLoopback?(): Promise<{ rawPcm16: Uint8Array; cleanPcm16: Uint8Array; sampleRate: number; durationMs: number; health?: AudioHealthMetrics } | null> | { rawPcm16: Uint8Array; cleanPcm16: Uint8Array; sampleRate: number; durationMs: number; health?: AudioHealthMetrics } | null
}

export interface RustScriptureEvent {
    reference: string
    book?: string
    chapter?: number
    verse?: number
    endVerse?: number | null
    kind?: string
    confidence: number
    autoPresent?: boolean
    verseText?: string
}

export interface DriverCallbacks {
    onSegment: (segment: TranscriberSegment) => void
    onError: (message: string) => void
    onInterim?: (text: string, lockedPrefix?: string) => void
    onVadState?: (vadState: "listening" | "speaking" | "processing") => void
    onScene?: (scene: SttScene, subLabel?: string) => void
    onAudioHealth?: (health: AudioHealthMetrics) => void
    onScripture?: (ev: RustScriptureEvent) => void
}

export const SEAM_MATCH_MAX_WORDS = 8

function normalizeWord(word: string): string {
    return word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")
}

// Edit distance capped at `maxEdits + 1` - the exact value above the cap never matters here.
function boundedEditDistance(a: string, b: string, maxEdits: number): number {
    if (Math.abs(a.length - b.length) > maxEdits) return maxEdits + 1

    let previousRow = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i++) {
        const row = [i]
        let rowMin = i
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            row[j] = Math.min(previousRow[j] + 1, row[j - 1] + 1, previousRow[j - 1] + cost)
            rowMin = Math.min(rowMin, row[j])
        }
        if (rowMin > maxEdits) return maxEdits + 1
        previousRow = row
    }
    return previousRow[b.length]
}

// One word is the other's leading fragment - what a decode cut short at a seam leaves behind.
function wordsPrefixPair(a: string, b: string): boolean {
    return a.length >= 4 && b.length >= 4 && a.length !== b.length && (a.startsWith(b) || b.startsWith(a))
}

/**
 * A seam word can come back slightly different from the re-decode (a cut fragment and its whole
 * word, a shifted ending) - near-equality absorbs that, while short words still have to match
 * exactly. Expects normalized (lowercased, punctuation-stripped) words.
 */
export function wordsRoughlyEqual(a: string, b: string): boolean {
    if (a === b) return true
    if (a.length < 4 || b.length < 4) return false
    if (wordsPrefixPair(a, b)) return true

    const maxEdits = Math.max(a.length, b.length) >= 7 ? 2 : 1
    return boundedEditDistance(a, b, maxEdits) <= maxEdits
}

// Drop leading words of `text` that repeat the tail of what was already emitted.
export function trimRepeatedLeadWords(previousTailWords: string[], text: string): string {
    const words = text.split(/\s+/).filter(Boolean)
    if (!words.length || !previousTailWords.length) return words.join(" ")

    const previous = previousTailWords.map(normalizeWord).filter(Boolean)
    const current = words.map(normalizeWord)

    const max = Math.min(previous.length, words.length, SEAM_MATCH_MAX_WORDS)
    for (let length = max; length >= 1; length--) {
        let matches = true
        let anchors = 0
        for (let i = 0; i < length; i++) {
            const prev = previous[previous.length - length + i]
            const curr = current[i]
            const anchored = Boolean(curr && (prev === curr || wordsPrefixPair(prev, curr)))
            if (!curr || (i === 0 ? !anchored : !wordsRoughlyEqual(prev, curr))) {
                matches = false
                break
            }
            if (anchored) anchors++
        }
        if (matches && anchors >= Math.ceil(length / 2)) {
            return words.slice(length).join(" ")
        }
    }

    return words.join(" ")
}

// Track the emitted tail the next trim compares against.
export function appendTailWords(tail: string[], text: string): string[] {
    return [...tail, ...text.split(/\s+/).filter(Boolean)].slice(-SEAM_MATCH_MAX_WORDS)
}

// REPETITION - a greedy RNN-T can lock into a cycle and emit the same phrase indefinitely.
// Preachers repeat deliberately, so the thresholds sit well above rhetorical repetition.

const MAX_PHRASE_TOKENS = 8

function minRepeatsFor(phraseTokens: number): number {
    if (phraseTokens === 1) return 8
    if (phraseTokens === 2) return 6
    return 4
}

function tokenizeWithOffsets(text: string): { text: string; at: number }[] {
    const pattern = /\S+/g
    const tokens: { text: string; at: number }[] = []
    let match: RegExpExecArray | null

    while ((match = pattern.exec(text)) !== null) {
        const normalized = match[0].toLowerCase().replace(/[^\p{L}\p{N}']/gu, "")
        if (normalized) tokens.push({ text: normalized, at: match.index })
    }
    return tokens
}

export function findRepeatedTail(text: string): number {
    const tokens = tokenizeWithOffsets(text)
    if (tokens.length < 8) return -1

    for (let size = 1; size <= MAX_PHRASE_TOKENS; size++) {
        const needed = minRepeatsFor(size)
        if (tokens.length < size * needed) continue

        const phrase = tokens
            .slice(-size)
            .map((t) => t.text)
            .join(" ")
        let repeats = 1
        let start = tokens.length - size

        while (start >= size) {
            const previous = tokens
                .slice(start - size, start)
                .map((t) => t.text)
                .join(" ")
            if (previous !== phrase) break
            start -= size
            repeats++
        }

        if (repeats >= needed) return tokens[start + size].at
    }
    return -1
}

// CONFIDENCE - the recognizer's own probability for the tokens behind a committed stretch of text.
// tokens.join("") is the result text with a leading space, so a character range of the text is
// the same range of the join shifted by that lead.

export function segmentConfidence(tokens: string[], logProbs: number[], text: string, from: number, to: number): number | undefined {
    if (!tokens.length || tokens.length !== logProbs.length || to <= from) return undefined

    const joined = tokens.join("")
    if (joined.trim() !== text) return undefined

    const lead = joined.length - joined.trimStart().length
    const start = from + lead
    const end = to + lead

    let sum = 0
    let count = 0
    let cursor = 0

    for (let i = 0; i < tokens.length; i++) {
        const next = cursor + tokens[i].length
        if (next > start && cursor < end) {
            sum += logProbs[i]
            count++
        }
        cursor = next
        if (cursor >= end) break
    }

    return count ? Math.round(Math.exp(sum / count) * 100) : undefined
}

// MUSIC - the model labels non-speech ("[MUSIC PLAYING]", "(upbeat music)") rather than inventing words for it.
// Shown in the transcript, never fed to detection.

const MUSIC_WORDS = /\b(music|musical|singing|sung|song|songs|instrumental|humming|chanting|applause|cheering)\b/i

export function isMusicAnnotation(text: string): boolean {
    if (/[♪♫]/.test(text)) return true

    // a label can arrive split across segments, so the closing bracket is optional at the end of the text
    const labels = text.match(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[[(*][^\])*]*$/g)
    if (!labels) return false
    return labels.some((label) => MUSIC_WORDS.test(label))
}

export function int16ToFloat32(buffer: Uint8Array): Float32Array {
    const count = Math.floor(buffer.byteLength / 2)
    const samples = new Float32Array(count)
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    for (let i = 0; i < count; i++) {
        samples[i] = view.getInt16(i * 2, true) / 32768
    }
    return samples
}

export function normalizeQuietAudio(samples: Float32Array, targetRms = 0.05, minRms = 0.012, maxGain = 2.5): Float32Array {
    let sumSq = 0
    for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i]
    const rms = Math.sqrt(sumSq / Math.max(1, samples.length))
    if (rms < minRms || rms >= targetRms) return samples

    const gain = Math.min(maxGain, targetRms / rms)
    const out = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
        out[i] = Math.max(-1, Math.min(1, samples[i] * gain))
    }
    return out
}

const NON_LATIN_SCRIPT_RE = /[\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/
const LATIN_LANGUAGES = new Set(["en", "es", "fr", "de", "pt", "it", "nl", "pl"])
const PHANTOM_HALLUCINATION_RE = /^(?:thank(?:s|\s+you)\s+(?:very\s+much\s+)?for\s+watching[.!,\s]*|please\s+subscribe[.!,\s]*|subscribe\s+to\s+(?:the|my|our)\s+channel[.!,\s]*|amara\.org[.!,\s]*|sous-titres(?:\s+r[ée]alis[ée]s)?.*|subtitles\s+by.*|gracias\s+por\s+ver.*|muito\s+obrigado(?:\s+por\s+assistir)?[.!,\s]*|obrigad[oa]\s+por\s+assistir[.!,\s]*|merci\s+d'avoir\s+regard[ée].*|vielen\s+dank\s+f[üu]rs\s+zuschauen.*|grazie\s+per\s+aver\s+guardato.*|the\s+end[.!,\s]*|you[.!,\s]*|bye[.!,\s]*)$/i
const SILENCE_ONLY_PHANTOM_RE = /^(?:thank(?:s|\s+you)(?:\s+(?:so|very)\s+much)?|you(?:'re|\s+are)\s+welcome|goodbye|good\s*bye|bye(?:\s+bye)?|see\s+you(?:\s+next\s+time)?|okay|ok|alright|uh\s*huh|mm+|mm-hmm|mhm+|hmm+|hym+|hymn|hm+|um+|uh+|ah+|oh+|huh|you)[.!,\s]*$/i
// Distinctive non-English function words across Cohere 2 Nano's 14 languages (Spanish, Portuguese, French, German, Italian, Dutch, Polish)
const FOREIGN_LATIN_WORD_RE = /\b(?:porque|entonces|gracias|obrigado|obrigada|voc[êe]|est[áa]n|tambi[ée]n|nosotros|ustedes|buenos|buenas|se[ñn]or|seigneur|iglesia|igreja|palabras|cap[íi]tulo|vers[íi]culo|vous|nous|merci|bonjour|bonsoir|avec|dans|pour|mais|tr[èe]s|c['’]est|qu['’]il|nicht|und|oder|aber|auch|sehr|danke|bitte|immer|wieder|schon|durch|heute|kirche|gottes|perch[ée]|anche|questo|questa|sono|siamo|grazie|buongiorno|signore|chiesa|waarom|omdat|maar|voor|niet|dank|goed|vandaag|dziękuję|proszę|bardzo|jestem|kt[óo]ry|kt[óo]ra|wszystko|b[óo]g)\b/gi
const FOREIGN_DIACRITIC_RE = /[çñßłąęśźżüöäãõêîôûàèìòùáéíóú¿¡]/gi

/**
 * Prevents multilingual Cohere/Earshot/Whisper decoders from emitting foreign-language drift or
 * YouTube/broadcast phantom silence hallucinations when a specific language is selected.
 * Drops standalone courtesy/filler phantom tokens ("Thank you.", "hmm", "hym") when:
 * - partial/interim (prevents ghost flash before real speech)
 * - VAD silent > 500ms
 * - short (< 1.0s) or low-RMS burst
 */
export function filterForeignHallucinations(
    text: string,
    language = "en",
    strictEnglish = true,
    opts?: { silentMs?: number; isInterim?: boolean; durationMs?: number; lowRms?: boolean }
): string {
    const clean = text.trim()
    if (!clean) return ""

    if (PHANTOM_HALLUCINATION_RE.test(clean)) return ""
    if (
        SILENCE_ONLY_PHANTOM_RE.test(clean) &&
        (opts?.isInterim || (opts?.silentMs ?? 0) > 500 || (opts?.durationMs !== undefined && opts.durationMs > 0 && opts.durationMs < 1000) || opts?.lowRms)
    ) {
        return ""
    }

    const baseLang = (language || "en").trim().toLowerCase().split(/[-_]/)[0] || "en"
    if (baseLang === "auto") return clean

    // For ANY selected Latin language (en, es, fr, de, pt, it, nl, pl), block non-Latin script hallucinations immediately
    if (LATIN_LANGUAGES.has(baseLang) && NON_LATIN_SCRIPT_RE.test(clean)) {
        return ""
    }

    if (baseLang !== "en" || !strictEnglish) return clean

    // Block foreign Latin-script drift when English is locked:
    // - >= 2 distinctive foreign function words in any length sentence
    // - >= 1 distinctive foreign function word in short <= 6-word segments
    // - >= 2 non-English diacritic characters (ñ, ç, ß, ü, ł, ą, etc.)
    const words = clean.split(/\s+/).filter(Boolean)
    const foreignHits = clean.match(FOREIGN_LATIN_WORD_RE)?.length || 0
    if (foreignHits >= 2 || (words.length <= 6 && foreignHits >= 1)) {
        return ""
    }
    const diacritics = clean.match(FOREIGN_DIACRITIC_RE)?.length || 0
    if (diacritics >= 2 && (words.length <= 8 || diacritics / Math.max(1, words.length) >= 0.25)) {
        return ""
    }

    return clean
}

const SENSEVOICE_BROKEN_SINGLE_RE = /^[A-Za-z]$/

/**
 * Strips SenseVoice special event/emotion tags (`<|...|>`), suppresses broken isolated-letter CTC
 * hallucinations (e.g. `"M G ASE NO LS G M"`), and converts ALL-CAPS ITN text cleanly to sentence case.
 */
export function normalizeSenseVoiceText(raw: string): { text: string; isMusic: boolean; isApplause: boolean } {
    const isMusic = /<\|(?:BGM|Music)\|>/i.test(raw)
    const isApplause = /<\|(?:Applause|Laughter)\|>/i.test(raw)
    let clean = raw.replace(/<\|[^|>]+\|>/g, " ").replace(/\s+/g, " ").trim()
    if (!clean) return { text: "", isMusic, isApplause }

    const tokens = clean.split(/\s+/).filter(Boolean)
    const badSingles = tokens.filter((t) => SENSEVOICE_BROKEN_SINGLE_RE.test(t) && !/^(?:a|i)$/i.test(t)).length
    if ((tokens.length === 1 && badSingles === 1) || (tokens.length >= 2 && badSingles >= 2 && badSingles / tokens.length >= 0.4)) {
        return { text: "", isMusic, isApplause }
    }

    const letters = clean.replace(/[^A-Za-z]/g, "")
    const upperCount = clean.replace(/[^A-Z]/g, "").length
    if (letters.length >= 2 && upperCount / letters.length > 0.75) {
        clean = clean.toLowerCase().replace(/^([^\p{L}]*)(\p{L})/u, (_, p, c) => `${p}${c.toUpperCase()}`)
        clean = clean.replace(/([.!?]\s+)(\p{L})/gu, (_, p, c) => `${p}${c.toUpperCase()}`)
        clean = clean.replace(/\bi\b/g, "I")
    }
    return { text: clean, isMusic, isApplause }
}

const BIBLICAL_WHISPER_PROMPT =
    "Genesis, Exodus, Leviticus, Numbers, Deuteronomy, Joshua, Judges, Ruth, Samuel, Kings, Chronicles, Ezra, Nehemiah, Esther, Job, Psalms, Proverbs, Ecclesiastes, Song of Solomon, Isaiah, Jeremiah, Lamentations, Ezekiel, Daniel, Hosea, Joel, Amos, Obadiah, Jonah, Micah, Nahum, Habakkuk, Zephaniah, Haggai, Zechariah, Malachi, Matthew, Mark, Luke, John, Acts, Romans, Corinthians, Galatians, Ephesians, Philippians, Colossians, Thessalonians, Timothy, Titus, Philemon, Hebrews, James, Peter, Jude, Revelation, Jesus Christ, Holy Spirit, Hallelujah, Amen."

/**
 * Encodes mono Float32Array [-1..1] audio as a standard 16-bit PCM RIFF/WAVE Buffer.
 */
export function encodePcm16WavBuffer(samples: Float32Array, sampleRate = SAMPLE_RATE): Buffer {
    const dataBytes = samples.length * 2
    const buf = Buffer.allocUnsafe(44 + dataBytes)
    buf.write("RIFF", 0, 4, "ascii")
    buf.writeUInt32LE(36 + dataBytes, 4)
    buf.write("WAVE", 8, 4, "ascii")
    buf.write("fmt ", 12, 4, "ascii")
    buf.writeUInt32LE(16, 16)
    buf.writeUInt16LE(1, 20)
    buf.writeUInt16LE(1, 22)
    buf.writeUInt32LE(sampleRate, 24)
    buf.writeUInt32LE(sampleRate * 2, 28)
    buf.writeUInt16LE(2, 32)
    buf.writeUInt16LE(16, 34)
    buf.write("data", 36, 4, "ascii")
    buf.writeUInt32LE(dataBytes, 40)

    let offset = 44
    for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i] || 0))
        buf.writeInt16LE(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), offset)
        offset += 2
    }
    return buf
}

export function buildWhisperPrompt(keyterms: string[], previousTail = ""): string {
    const tail = previousTail.trim().slice(-180)
    const custom = keyterms.slice(0, 28).join(", ")
    return [custom, BIBLICAL_WHISPER_PROMPT, tail].filter(Boolean).join(" ").slice(0, 720)
}

const SCRIPTURE_CUE_HINT_RE =
    /\b(?:chapter|chap|ch\.?|verse|verses|ver|ves|vs|psalm|psalms|genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|ezra|nehemiah|esther|job|proverbs|ecclesiastes|song|isaiah|jeremiah|lamentations|ezekiel|daniel|hosea|joel|amos|obadiah|jonah|micah|nahum|habakkuk|zephaniah|haggai|zechariah|malachi|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation|continue|next|previous|go\s+back|back\s+up|keep\s+reading|read\s+on)\b|\d+\s*[:]\s*\d+/i

/**
 * Fast microsecond heuristic identifying partials that likely carry a Bible reference,
 * verse/chapter jump, or reading-navigation command so live lag shedding prioritizes them.
 */
export function hasScriptureOrNavCue(text: string): boolean {
    const clean = (text || "").trim()
    if (!clean) return false
    if (SCRIPTURE_CUE_HINT_RE.test(clean)) return true
    return clean.split(/\s+/).length <= 5 && /\b\d{1,3}\b/.test(clean)
}

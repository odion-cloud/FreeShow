/**
 * Live audio utterance segmenter ported from earshot (C:\laragon\www\earshot\src\live.ts)
 *
 * Key design principles vs short fixed chunkers:
 * 1. 30 ms frames (480 samples @ 16 kHz) with 0.5 s pre-roll so opening consonants are never clipped.
 * 2. Adaptive 10th-percentile ambient noise floor that only updates outside active speech (never latches onto loud preaching).
 * 3. ~1.0 s end-of-utterance silence threshold so mid-phrase breaths stay together inside full sentence context.
 * 4. 20 s max window with quietest-100ms split search [5s..2s before end] + seamless sentence continuation.
 */

export const EARSHOT_SAMPLE_RATE = 16000
export const EARSHOT_FRAME_SAMPLES = 480 // 30 ms at 16 kHz
export const EARSHOT_PREROLL_FRAMES = 17 // ~0.51 s pre-roll before speech onset
export const EARSHOT_MIN_SPEECH_FRAMES = 8 // ~0.24 s continuous speech to open utterance
export const EARSHOT_END_SILENCE_FRAMES = 14 // ~0.42 s default trailing silence (Cohere Q4 overrides to 20 = 0.60 s)
export const EARSHOT_TRAILING_KEEP_FRAMES = 5 // ~0.15 s release tail preserved at end of pause
export const EARSHOT_MAX_SEGMENT_SAMPLES = 4.8 * EARSHOT_SAMPLE_RATE // balanced default sliding segment
export const EARSHOT_SPLIT_SEARCH_START = 1.4 * EARSHOT_SAMPLE_RATE
export const EARSHOT_SPLIT_SEARCH_END = 0.35 * EARSHOT_SAMPLE_RATE
export const EARSHOT_SPLIT_WIN = Math.round(0.1 * EARSHOT_SAMPLE_RATE) // 100 ms search window
export const EARSHOT_SPLIT_STEP = Math.round(0.01 * EARSHOT_SAMPLE_RATE) // 10 ms stride
export const EARSHOT_NOISE_HISTORY = 100 // ~3.0 s sliding window

const PROTECTED_STARTERS = new Set(["God", "Lord", "Jesus", "Christ", "Spirit", "Father", "Holy", "Bible", "Israel", "Zion", "Amen"])

export interface LiveSegment {
    audio: Float32Array
    startSample: number
    endSample: number
    forced: boolean
    speechFrames?: number
}

interface OpenUtterance {
    parts: Float32Array[]
    samples: number
    startSample: number
    speechFrames: number
    trailingSilenceFrames: number
}

export function frameRms(samples: Float32Array, start = 0, end = samples.length): number {
    const len = end - start
    if (len <= 0) return 0
    let sumSq = 0
    for (let i = start; i < end; i++) {
        const v = samples[i]
        sumSq += v * v
    }
    return Math.sqrt(sumSq / len)
}

export function concatFloat32(parts: Float32Array[], totalLength?: number): Float32Array {
    if (parts.length === 1 && (totalLength === undefined || totalLength === parts[0].length)) {
        return parts[0]
    }
    const len = totalLength ?? parts.reduce((acc, p) => acc + p.length, 0)
    const out = new Float32Array(len)
    let offset = 0
    for (const p of parts) {
        out.set(p, offset)
        offset += p.length
    }
    return out
}

export function endsSentence(text: string): boolean {
    return /[.!?。！？]["'”’)\]]*$/u.test(text.trim())
}

/**
 * Decapitalize sentence-initial casing when continuing across a 20 s forced split,
 * while preserving acronyms ("I", "NBA") and sacred / theological proper starters.
 */
export function decapitalizeContinuation(text: string): string {
    const trimmed = text.trim()
    if (!trimmed) return trimmed
    const firstWordMatch = trimmed.match(/^[^\p{L}]*([\p{L}]+)/u)
    if (firstWordMatch && PROTECTED_STARTERS.has(firstWordMatch[1])) return trimmed
    return trimmed.replace(/^(\P{L}*)(\p{Lu})(\p{Ll})/u, (_, prefix: string, first: string, second: string) => prefix + first.toLowerCase() + second)
}

export function normalizeContextWord(word: string): string {
    return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

/**
 * Strips prepended rolling-context prefix words from an AED model transcript (e.g. Cohere Nano),
 * anchoring cleanly around the expected boundary so repeated identical sentences stay intact.
 */
export function stripLeftContext(fullText: string, prefixWordCount: number, prefixNormWords: string[]): string {
    const clean = fullText.trim()
    if (!clean) return ""
    if (!prefixWordCount || !prefixNormWords.length) return clean

    const rawWords = clean.split(/\s+/).filter(Boolean)
    const tailAnchor = prefixNormWords.slice(-Math.min(3, prefixNormWords.length))
    const searchStart = Math.max(0, prefixWordCount - tailAnchor.length)
    const searchEnd = Math.min(rawWords.length, prefixWordCount + 4)

    for (let i = searchStart; i <= searchEnd - tailAnchor.length; i++) {
        let matched = true
        for (let k = 0; k < tailAnchor.length; k++) {
            if (normalizeContextWord(rawWords[i + k]) !== tailAnchor[k]) {
                matched = false
                break
            }
        }
        if (matched) {
            return rawWords.slice(i + tailAnchor.length).join(" ").trim()
        }
    }

    if (rawWords.length <= prefixWordCount) return ""
    return rawWords.slice(prefixWordCount).join(" ").trim()
}

export class RollingAudioContext {
    private entries: Array<{ audio: Float32Array; words: string[]; endSample: number }> = []
    private readonly maxPrefixSamples: number
    private readonly maxGapSamples: number
    private readonly maxEntries: number

    constructor(maxPrefixSeconds = 5.5, maxGapSeconds = 12, maxEntries = 2) {
        this.maxPrefixSamples = Math.round(maxPrefixSeconds * EARSHOT_SAMPLE_RATE)
        this.maxGapSamples = Math.round(maxGapSeconds * EARSHOT_SAMPLE_RATE)
        this.maxEntries = maxEntries
    }

    clear() {
        this.entries = []
    }

    buildMerged(currentAudio: Float32Array, currentStartSample: number): { audio: Float32Array; prefixWordCount: number; prefixNormWords: string[] } {
        if (!this.entries.length) {
            return { audio: currentAudio, prefixWordCount: 0, prefixNormWords: [] }
        }
        const lastEnd = this.entries[this.entries.length - 1].endSample
        if (currentStartSample - lastEnd > this.maxGapSamples) {
            this.entries = []
            return { audio: currentAudio, prefixWordCount: 0, prefixNormWords: [] }
        }

        const totalPrefixSamples = this.entries.reduce((acc, e) => acc + e.audio.length, 0)
        const merged = new Float32Array(totalPrefixSamples + currentAudio.length)
        let pos = 0
        const words: string[] = []
        for (const e of this.entries) {
            merged.set(e.audio, pos)
            pos += e.audio.length
            words.push(...e.words)
        }
        merged.set(currentAudio, pos)
        const prefixNormWords = words.map(normalizeContextWord).filter(Boolean)
        return { audio: merged, prefixWordCount: words.length, prefixNormWords }
    }

    push(segmentAudio: Float32Array, committedText: string, endSample: number) {
        const words = committedText.trim().split(/\s+/).filter(Boolean)
        if (!words.length || !segmentAudio.length) return
        this.entries.push({ audio: segmentAudio, words, endSample })
        while (this.entries.length > this.maxEntries || this.entries.reduce((acc, e) => acc + e.audio.length, 0) > this.maxPrefixSamples) {
            this.entries.shift()
        }
    }
}

export class EarshotLiveSegmenter {
    totalSamples = 0
    noiseFloor = 0.0005
    version = 0

    private readonly maxSegmentSamples: number
    private readonly endSilenceFrames: number
    private readonly splitSearchStart: number
    private readonly splitSearchEnd: number
    private carry = new Float32Array(0)
    private preroll: Float32Array[] = []
    private noiseHistory: number[] = []
    private open: OpenUtterance | null = null

    constructor(opts?: { maxSegmentSamples?: number; endSilenceFrames?: number; splitSearchStart?: number; splitSearchEnd?: number }) {
        this.maxSegmentSamples = Math.max(2 * EARSHOT_SAMPLE_RATE, opts?.maxSegmentSamples || EARSHOT_MAX_SEGMENT_SAMPLES)
        this.endSilenceFrames = Math.max(8, opts?.endSilenceFrames || EARSHOT_END_SILENCE_FRAMES)
        this.splitSearchStart = Math.max(EARSHOT_FRAME_SAMPLES * 4, opts?.splitSearchStart || EARSHOT_SPLIT_SEARCH_START)
        this.splitSearchEnd = Math.max(EARSHOT_FRAME_SAMPLES, opts?.splitSearchEnd || EARSHOT_SPLIT_SEARCH_END)
    }

    isSpeaking(): boolean {
        return this.open !== null
    }

    currentAudio(): Float32Array | null {
        if (!this.open || this.open.samples <= 0) return null
        return concatFloat32(this.open.parts, this.open.samples)
    }

    currentSpeechFrames(): number {
        return this.open?.speechFrames ?? 0
    }

    feed(samples: Float32Array): LiveSegment[] {
        if (!samples.length) return []

        let combined = samples
        if (this.carry.length > 0) {
            combined = new Float32Array(this.carry.length + samples.length)
            combined.set(this.carry, 0)
            combined.set(samples, this.carry.length)
        }

        const emitted: LiveSegment[] = []
        let offset = 0
        while (offset + EARSHOT_FRAME_SAMPLES <= combined.length) {
            const frame = combined.slice(offset, offset + EARSHOT_FRAME_SAMPLES)
            offset += EARSHOT_FRAME_SAMPLES
            this.totalSamples += EARSHOT_FRAME_SAMPLES
            const seg = this.processFrame(frame)
            if (seg) emitted.push(seg)
        }

        this.carry = combined.slice(offset)
        return emitted
    }

    flush(): LiveSegment | null {
        let seg: LiveSegment | null = null
        if (this.open && this.open.samples > 0 && this.open.speechFrames >= EARSHOT_MIN_SPEECH_FRAMES) {
            const hasCarry = this.carry.length > 0
            const parts = hasCarry ? [...this.open.parts, this.carry] : this.open.parts
            const totalLen = this.open.samples + (hasCarry ? this.carry.length : 0)
            seg = {
                audio: concatFloat32(parts, totalLen),
                startSample: this.open.startSample,
                endSample: this.open.startSample + totalLen,
                forced: false,
                speechFrames: this.open.speechFrames
            }
        }

        this.open = null
        this.preroll = []
        this.carry = new Float32Array(0)
        return seg
    }

    /** Soft periodic hygiene on quiet gaps: keeps noise floor fresh across multi-hour sermons without clipping speech. */
    softResetNoiseFloor(): void {
        if (this.open) return
        if (this.noiseHistory.length > 20) {
            this.noiseHistory = this.noiseHistory.slice(-20)
        }
        this.preroll = []
    }

    private updateNoiseFloor(rms: number) {
        this.noiseHistory.push(rms)
        if (this.noiseHistory.length > EARSHOT_NOISE_HISTORY) {
            this.noiseHistory.shift()
        }
        const sorted = [...this.noiseHistory].sort((a, b) => a - b)
        const p10 = sorted[Math.floor(sorted.length * 0.1)] ?? rms
        this.noiseFloor = Math.min(0.015, p10)
    }

    private processFrame(frame: Float32Array): LiveSegment | null {
        const rms = frameRms(frame)

        if (!this.open || rms <= this.noiseFloor) {
            this.updateNoiseFloor(rms)
        }

        const threshold = Math.max(0.002, 3 * this.noiseFloor)
        const warmed = this.noiseHistory.length >= 3
        const isSpeech = warmed && rms > threshold

        if (!this.open) {
            if (isSpeech) {
                const frames = [...this.preroll, frame]
                const prerollSamples = frames.reduce((acc, p) => acc + p.length, 0)
                this.open = {
                    parts: frames,
                    samples: prerollSamples,
                    startSample: Math.max(0, this.totalSamples - prerollSamples),
                    speechFrames: 1,
                    trailingSilenceFrames: 0
                }
                this.preroll = []
                this.version++
            } else {
                this.preroll.push(frame)
                if (this.preroll.length > EARSHOT_PREROLL_FRAMES) {
                    this.preroll.shift()
                }
            }
            return null
        }

        this.open.parts.push(frame)
        this.open.samples += frame.length
        this.version++

        if (isSpeech) {
            this.open.speechFrames++
            this.open.trailingSilenceFrames = 0
        } else {
            this.updateNoiseFloor(rms)
            this.open.trailingSilenceFrames++
        }

        if (this.open.trailingSilenceFrames >= this.endSilenceFrames) {
            const enoughSpeech = this.open.speechFrames >= EARSHOT_MIN_SPEECH_FRAMES
            let seg: LiveSegment | null = null
            if (enoughSpeech) {
                const full = concatFloat32(this.open.parts, this.open.samples)
                const dropFrames = Math.max(0, this.endSilenceFrames - EARSHOT_TRAILING_KEEP_FRAMES)
                const keepSamples = Math.max(EARSHOT_FRAME_SAMPLES, full.length - dropFrames * EARSHOT_FRAME_SAMPLES)
                seg = {
                    audio: full.subarray(0, keepSamples),
                    startSample: this.open.startSample,
                    endSample: this.open.startSample + keepSamples,
                    forced: false,
                    speechFrames: this.open.speechFrames
                }
            }
            this.open = null
            return seg
        }

        if (this.open.samples >= this.maxSegmentSamples) {
            const full = concatFloat32(this.open.parts, this.open.samples)
            const lo = Math.max(EARSHOT_FRAME_SAMPLES, full.length - this.splitSearchStart)
            const hi = Math.max(lo + 1, full.length - this.splitSearchEnd)

            let cut = lo
            let minRms = Infinity
            for (let i = lo; i + EARSHOT_SPLIT_WIN <= hi; i += EARSHOT_SPLIT_STEP) {
                const e = frameRms(full, i, i + EARSHOT_SPLIT_WIN)
                if (e < minRms) {
                    minRms = e
                    cut = i + Math.floor(EARSHOT_SPLIT_WIN / 2)
                }
            }
            cut = Math.max(EARSHOT_FRAME_SAMPLES, Math.floor(cut / EARSHOT_FRAME_SAMPLES) * EARSHOT_FRAME_SAMPLES)

            const seg: LiveSegment = {
                audio: full.subarray(0, cut),
                startSample: this.open.startSample,
                endSample: this.open.startSample + cut,
                forced: true,
                speechFrames: this.open.speechFrames
            }

            const remainder = full.slice(cut)
            const remFrames = Math.max(1, Math.floor(remainder.length / EARSHOT_FRAME_SAMPLES))
            this.open = remainder.length
                ? {
                      parts: [remainder],
                      samples: remainder.length,
                      startSample: this.open.startSample + cut,
                      speechFrames: remFrames,
                      trailingSilenceFrames: 0
                  }
                : null
            return seg
        }

        return null
    }
}

export interface BacklogShedItem {
    audio: Float32Array
    partial?: string
    enqueuedAt?: number
}

/**
 * Enforces strict live-head priority: keeps at most 1 fresh segment queued and immediately drops
 * stale past segments (> maxAgeMs or > maxLagSamples) so multi-hour sermons NEVER fall behind
 * transcribing old words. Scripture/nav cues are promoted cleanly before shedding.
 */
export function shedStaleQueueItems<T extends BacklogShedItem>(
    queue: T[],
    maxLagSamples: number,
    isScriptureCue: (text: string) => boolean,
    maxAgeMs = 3500,
    nowMs = Date.now()
): { promoted: T[]; droppedCount: number } {
    const promoted: T[] = []
    let droppedCount = 0
    if (!queue.length) return { promoted, droppedCount }

    // 1. Drop any head items that are already older than maxAgeMs (CPU throttle / thermal spike recovery)
    while (queue.length > 1 && queue[0].enqueuedAt && nowMs - queue[0].enqueuedAt > maxAgeMs) {
        const stale = queue.shift()!
        const partial = (stale.partial || "").trim()
        if (partial && isScriptureCue(partial)) promoted.push(stale)
        else droppedCount++
    }

    if (queue.length <= 1) return { promoted, droppedCount }

    // 2. Keep backlog bounded within maxLagSamples (never silently drop the second utterance when under lag budget)
    let totalQueued = queue.reduce((acc, item) => acc + item.audio.length, 0)
    while (queue.length > 1 && totalQueued > maxLagSamples) {
        const stale = queue.shift()!
        totalQueued -= stale.audio.length
        const partial = (stale.partial || "").trim()
        if (partial && isScriptureCue(partial)) {
            promoted.push(stale)
        } else {
            droppedCount++
        }
    }
    return { promoted, droppedCount }
}

/**
 * Keeps an OnlineRecognizer's pending PCM chunk queue within `maxLagSamples` (default <= 1.6 s)
 * by discarding older audio above `keepTailSamples` so CPU decode jumps cleanly to the live head.
 */
export function shedStreamingAudioQueue(
    chunks: Float32Array[],
    maxLagSamples: number,
    keepTailSamples: number
): { totalSamples: number; droppedSamples: number } {
    let totalSamples = chunks.reduce((acc, c) => acc + c.length, 0)
    if (totalSamples <= maxLagSamples || chunks.length <= 1) {
        return { totalSamples, droppedSamples: 0 }
    }

    let droppedSamples = 0
    while (chunks.length > 1 && totalSamples - chunks[0].length >= keepTailSamples) {
        const old = chunks.shift()!
        totalSamples -= old.length
        droppedSamples += old.length
    }
    return { totalSamples, droppedSamples }
}


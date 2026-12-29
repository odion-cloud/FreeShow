export function resolveIgnoreInternalAudio(stt?: { inputProfile?: string; ignoreInternalAudio?: boolean; recordSystemAudio?: boolean }): boolean {
    if (stt?.recordSystemAudio) return typeof stt.ignoreInternalAudio === "boolean" ? stt.ignoreInternalAudio : (stt?.inputProfile || "mic") !== "soundboard"
    if (typeof stt?.ignoreInternalAudio === "boolean") return stt.ignoreInternalAudio
    return (stt?.inputProfile || "mic") !== "soundboard"
}

export function resolveAudioCaptureSources(stt?: {
    inputProfile?: string
    ignoreInternalAudio?: boolean
    recordMicrophone?: boolean
    recordSystemAudio?: boolean
}): { recordMic: boolean; recordSystemAudio: boolean; ignoreInternalAudio: boolean } {
    const recordMic = stt?.recordMicrophone ?? true
    const recordSystemAudio = Boolean(stt?.recordSystemAudio)
    const ignoreInternalAudio = resolveIgnoreInternalAudio(stt)
    return { recordMic, recordSystemAudio, ignoreInternalAudio }
}

export interface SttLatencyTrace {
    utteranceId: string
    engine: string
    micSentAt?: number
    mainRecvAt?: number
    emittedAt?: number
    partialRecvAt?: number
    trackerStartAt?: number
    trackerDoneAt?: number
    outputProjectedAt?: number
    ipcMs?: number
    detectorMs?: number
    settleMs?: number
    totalFromPartialMs?: number
    matchedRef?: string
    matchedKind?: string
    isFinal?: boolean
}

export interface SttLatencySummary {
    sampleCount: number
    engine: string
    medianIpcMs: number
    medianDetectorMs: number
    medianEndToEndFromPartialMs: number
    medianMicToFirstPartialMs: number
    /** Go/No-Go Phase 0 diagnosis: identifies where delay concentrates */
    dominantBottleneck: "insufficient_data" | "stt_engine_partial_lag" | "detector_blocking" | "ipc_relay" | "sub_250ms_healthy"
    recentTraces: SttLatencyTrace[]
}

const MAX_TRACES = 60
const SILENCE_ROTATION_MS = 1600

function median(values: number[]): number {
    if (!values.length) return 0
    const sorted = [...values].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Lightweight Phase 0 latency tracer measuring each hop across:
 *   Mic Worklet -> IPC Main Relay -> STT Driver Emit -> Transcript Recv -> Tier-1 Tracker -> $outputs
 */
export class SttTelemetry {
    private static traces: SttLatencyTrace[] = []
    private static byUtterance = new Map<string, SttLatencyTrace>()
    private static activeEngine = "unknown"
    private static lastMicSentAt = 0
    private static lastFirstSpeechMicAt = 0
    private static lastSpeechActivityAt = 0
    private static utteranceSeq = 0
    private static activeUtteranceId = ""
    private static lastPartialAt = 0
    private static vadAlive = false
    private static vadSpeechActive = false
    private static vadLastActiveAt = 0
    private static vadArmedAt = 0

    static setEngine(engine: string) {
        if (engine) this.activeEngine = engine
    }

    static recordVadState(speechActive: boolean, vadAlive: boolean, nowMs = Date.now()) {
        this.vadAlive = vadAlive
        this.vadSpeechActive = speechActive
        if (!this.vadArmedAt && vadAlive) this.vadArmedAt = nowMs
        if (speechActive) this.vadLastActiveAt = nowMs
    }

    static getSilenceDurationMs(nowMs = Date.now()): number {
        if (!this.vadAlive || this.vadSpeechActive) return 0
        const baseline = this.vadLastActiveAt || this.vadArmedAt
        if (!baseline) return 0
        return Math.max(0, nowMs - baseline)
    }

    static recordMicAudioFrame(isSpeechActive: boolean, nowMs = Date.now()) {
        this.lastMicSentAt = nowMs
        if (isSpeechActive) {
            if (!this.lastFirstSpeechMicAt || nowMs - this.lastSpeechActivityAt > SILENCE_ROTATION_MS) {
                this.lastFirstSpeechMicAt = nowMs
            }
            this.lastSpeechActivityAt = nowMs
        }
    }

    /**
     * Returns a stable utteranceId across consecutive partial revisions of the same utterance.
     * Resets on finalize() or after >1.6s silence gap so consumedCommands keys remain stable.
     */
    static nextOrCurrentUtteranceId(isFinal: boolean, nowMs = Date.now()): string {
        if (!this.activeUtteranceId || nowMs - this.lastPartialAt > SILENCE_ROTATION_MS) {
            this.utteranceSeq += 1
            this.activeUtteranceId = `utt-${this.utteranceSeq}`
        }
        this.lastPartialAt = nowMs
        const id = this.activeUtteranceId
        if (isFinal) {
            this.activeUtteranceId = ""
        }
        return id
    }

    static recordPartialReceived(
        utteranceId: string,
        opts: { emittedAt?: number; partialRecvAt?: number; isFinal?: boolean; engine?: string }
    ): SttLatencyTrace {
        const recvAt = opts.partialRecvAt ?? Date.now()
        const engine = opts.engine || this.activeEngine
        let trace = this.byUtterance.get(utteranceId)
        if (!trace) {
            trace = {
                utteranceId,
                engine,
                micSentAt: this.lastFirstSpeechMicAt || this.lastMicSentAt || undefined,
                emittedAt: opts.emittedAt,
                partialRecvAt: recvAt,
                isFinal: opts.isFinal
            }
            this.byUtterance.set(utteranceId, trace)
            this.traces.push(trace)
            if (this.traces.length > MAX_TRACES) {
                const evicted = this.traces.shift()
                if (evicted) this.byUtterance.delete(evicted.utteranceId)
            }
        } else {
            if (opts.emittedAt && !trace.emittedAt) trace.emittedAt = opts.emittedAt
            if (opts.isFinal) trace.isFinal = true
        }

        if (opts.emittedAt && trace.ipcMs === undefined) {
            trace.ipcMs = Math.max(0, recvAt - opts.emittedAt)
        }
        return trace
    }

    static recordDetection(
        utteranceId: string,
        opts: { trackerStartAt: number; trackerDoneAt: number; matchedRef?: string; matchedKind?: string; settleMs?: number }
    ) {
        const trace = this.byUtterance.get(utteranceId)
        if (!trace) return
        trace.trackerStartAt = opts.trackerStartAt
        trace.trackerDoneAt = opts.trackerDoneAt
        trace.detectorMs = Math.max(0, Number((opts.trackerDoneAt - opts.trackerStartAt).toFixed(3)))
        if (opts.matchedRef) trace.matchedRef = opts.matchedRef
        if (opts.matchedKind) trace.matchedKind = opts.matchedKind
        if (opts.settleMs !== undefined) trace.settleMs = opts.settleMs
    }

    static recordProjected(utteranceId: string, matchedRef: string, projectedAt = Date.now()) {
        const trace = this.byUtterance.get(utteranceId)
        if (!trace) return
        trace.outputProjectedAt = projectedAt
        trace.matchedRef = matchedRef
        if (trace.partialRecvAt) {
            trace.totalFromPartialMs = Math.max(0, projectedAt - trace.partialRecvAt)
        }
    }

    static reset() {
        this.traces = []
        this.byUtterance.clear()
        this.activeUtteranceId = ""
        this.lastPartialAt = 0
        this.lastMicSentAt = 0
        this.lastFirstSpeechMicAt = 0
    }

    static getSummary(): SttLatencySummary {
        const recent = this.traces.slice(-20)
        const ipcs = recent.map((t) => t.ipcMs).filter((n): n is number => typeof n === "number")
        const detectors = recent.map((t) => t.detectorMs).filter((n): n is number => typeof n === "number")
        const partialsToProj = recent.map((t) => t.totalFromPartialMs).filter((n): n is number => typeof n === "number")
        const micToPartial = recent
            .filter((t) => typeof t.partialRecvAt === "number" && typeof t.micSentAt === "number" && t.partialRecvAt >= t.micSentAt && t.partialRecvAt - t.micSentAt < 15000)
            .map((t) => t.partialRecvAt! - t.micSentAt!)

        const medIpc = Number(median(ipcs).toFixed(2))
        const medDet = Number(median(detectors).toFixed(3))
        const medE2E = Number(median(partialsToProj).toFixed(2))
        const medStt = Number(median(micToPartial).toFixed(1))

        let dominantBottleneck: SttLatencySummary["dominantBottleneck"] = "insufficient_data"
        if (recent.length >= 2) {
            if (medDet > 50) dominantBottleneck = "detector_blocking"
            else if (medIpc >= 10) dominantBottleneck = "ipc_relay"
            else if (medStt > 600) dominantBottleneck = "stt_engine_partial_lag"
            else dominantBottleneck = "sub_250ms_healthy"
        }

        return {
            sampleCount: this.traces.length,
            engine: this.activeEngine,
            medianIpcMs: medIpc,
            medianDetectorMs: medDet,
            medianEndToEndFromPartialMs: medE2E,
            medianMicToFirstPartialMs: medStt,
            dominantBottleneck,
            recentTraces: recent
        }
    }
}

if (typeof globalThis !== "undefined") {
    ;(globalThis as any).__freeshowAiLatency = () => SttTelemetry.getSummary()
}


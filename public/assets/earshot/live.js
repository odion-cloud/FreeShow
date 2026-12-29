// Live transcription from the microphone, modelled on simonw/cohere-transcribe-ui's live mode:
// energy VAD splits speech into utterances; the open utterance is re-transcribed every 0.3 s of
// new audio (tentative text) and committed after 1 s of silence, or force-split at 20 s.
// Re-reading is budgeted by time as well: after each re-read the next one waits until re-reads have used at most
// PARTIAL_DUTY of the time since, so a long utterance, a slow device or media played faster than real time gets
// fewer tentative updates instead of a backlog. Committed utterances always go first.
import { SAMPLE_RATE } from "./features.js";
const FRAME = 480; // 30 ms at 16 kHz
const PREROLL_FRAMES = 18; // ~0.54 s kept before speech onset
const END_SILENCE_FRAMES = 10; // ~0.30 s trailing silence snappily commits finished phrases
const MIN_SPEECH_FRAMES = Math.ceil(0.15 / 0.03);
const PARTIAL_EVERY = 0.42 * SAMPLE_RATE;
const PARTIAL_DUTY = 0.35;
const MAX_SEGMENT = 2.8 * SAMPLE_RATE;
const MAX_LIVE_LAG_SAMPLES = 2.6 * SAMPLE_RATE;
const SPLIT_SEARCH = [1.0 * SAMPLE_RATE, 0.25 * SAMPLE_RATE]; // look for a quiet split 1.0 s..0.25 s before the end
const SCRIPTURE_CUE_HINT_RE =
    /\b(?:chapter|chap|ch\.?|verse|verses|ver|ves|vs|psalm|psalms|genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|ezra|nehemiah|esther|job|proverbs|ecclesiastes|song|isaiah|jeremiah|lamentations|ezekiel|daniel|hosea|joel|amos|obadiah|jonah|micah|nahum|habakkuk|zephaniah|haggai|zechariah|malachi|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation|continue|next|previous|go\s+back|back\s+up|keep\s+reading|read\s+on)\b|\d+\s*[:]\s*\d+/i;
function hasScriptureOrNavCue(text) {
    const clean = String(text || "").trim();
    if (!clean) return false;
    if (SCRIPTURE_CUE_HINT_RE.test(clean)) return true;
    return clean.split(/\s+/).length <= 5 && /\b\d{1,3}\b/.test(clean);
}
const NOISE_HISTORY = 100;
const MIN_SPEECH_RMS = 0.002; // absolute floor; mostly the adaptive 3x-noise threshold decides

function normCtxWord(w) { return w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""); }
function stripContextWords(fullText, prefixWordCount, prefixNormWords) {
    const clean = String(fullText || "").trim();
    if (!clean) return "";
    if (!prefixWordCount || !prefixNormWords.length) return clean;
    const rawWords = clean.split(/\s+/).filter(Boolean);
    const tailAnchor = prefixNormWords.slice(-Math.min(3, prefixNormWords.length));
    const searchStart = Math.max(0, prefixWordCount - tailAnchor.length);
    const searchEnd = Math.min(rawWords.length, prefixWordCount + 4);
    for (let i = searchStart; i <= searchEnd - tailAnchor.length; i++) {
        let ok = true;
        for (let k = 0; k < tailAnchor.length; k++) {
            if (normCtxWord(rawWords[i + k]) !== tailAnchor[k]) { ok = false; break; }
        }
        if (ok) return rawWords.slice(i + tailAnchor.length).join(" ").trim();
    }
    return rawWords.length <= prefixWordCount ? "" : rawWords.slice(prefixWordCount).join(" ").trim();
}
/** Local Agreement (transcribe2-streaming LCP): lock prefix words that stayed invariant across consecutive decodes. */
function computeStableAgreement(prevText, nextText) {
    const prev = String(prevText || "").trim().split(/\s+/).filter(Boolean);
    const curr = String(nextText || "").trim().split(/\s+/).filter(Boolean);
    if (!curr.length) return { lockedPrefix: "", speculativeTail: "" };
    let shared = 0;
    const cap = Math.min(prev.length, curr.length);
    while (shared < cap && prev[shared].toLowerCase().replace(/[.,!?]+$/, "") === curr[shared].toLowerCase().replace(/[.,!?]+$/, "")) {
        shared++;
    }
    // Keep at least the trailing partial word tentative unless sentence punctuation already closed it
    const lockCount = shared === curr.length && !/[.!?]$/.test(curr[curr.length - 1] || "") ? Math.max(0, shared - 1) : shared;
    return {
        lockedPrefix: curr.slice(0, lockCount).join(" "),
        speculativeTail: curr.slice(lockCount).join(" ")
    };
}
const WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const len = input[0].length;
      for (let i = 0; i < len; i++) {
        let s = 0;
        for (let c = 0; c < input.length; c++) s += input[c][i];
        this.buf[this.n++] = s / input.length;
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("capture", Capture);
`;
/** Anti-aliased 25-tap Hann windowed-sinc FIR low-pass resampler from device rate to 16 kHz. */
function makeResampler(fromRate) {
    if (fromRate === SAMPLE_RATE) return (input) => input;
    const halfTaps = 12;
    const size = halfTaps * 2 + 1;
    const cutoff = Math.min(SAMPLE_RATE * 0.45, fromRate * 0.45) / fromRate;
    const kernel = new Float32Array(size);
    let kSum = 0;
    for (let i = 0; i < size; i++) {
        const n = i - halfTaps;
        const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n);
        const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
        kernel[i] = sinc * win;
        kSum += kernel[i];
    }
    if (kSum > 0) for (let i = 0; i < size; i++) kernel[i] /= kSum;

    const r = fromRate / SAMPLE_RATE;
    let history = new Float32Array(size + 128);
    let historyLen = 0;
    let phase = 0;

    return (input) => {
        const needed = historyLen + input.length;
        if (needed > history.length) {
            const grown = new Float32Array(needed + 128);
            grown.set(history.subarray(0, historyLen));
            history = grown;
        }
        history.set(input, historyLen);
        historyLen = needed;

        const out = [];
        const limit = historyLen - halfTaps - 1;
        while (phase < limit) {
            const idx0 = Math.floor(phase);
            const frac = phase - idx0;
            if (idx0 >= halfTaps) {
                let s0 = 0, s1 = 0;
                for (let k = 0; k < size; k++) {
                    const w = kernel[k];
                    const off = idx0 - halfTaps + k;
                    s0 += history[off] * w;
                    s1 += history[off + 1] * w;
                }
                out.push(s0 + (s1 - s0) * frac);
            }
            phase += r;
        }
        const consume = Math.max(0, Math.floor(phase) - halfTaps);
        if (consume > 0 && consume <= historyLen) {
            history.copyWithin(0, consume, historyLen);
            historyLen -= consume;
            phase -= consume;
        }
        return new Float32Array(out);
    };
}
const concat = (parts) => {
    const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
};
const rms = (x, a = 0, b = x.length) => {
    let s = 0;
    for (let i = a; i < b; i++)
        s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, b - a));
};
const endsSentence = (t) => /[.!?。！？]["'”’)\]]*$/.test(t.trim());
const decapitalize = (t) => t.replace(/^(\P{L}*)(\p{Lu})(\p{Ll})/u, (_, p, a, b) => p + a.toLowerCase() + b);
export class LiveSession {
    asr;
    language;
    mode;
    onUpdate;
    onLevel;
    onFrame;
    finals;
    recording;
    total;
    carry;
    preroll;
    noise;
    seg;
    queue;
    tentative;
    tentativeSeg;
    busy;
    level;
    latencyMs;
    /** the next utterance continues a sentence that a forced split cut */
    continuing;
    segId;
    running;
    stopping;
    resolveStop;
    ctx;
    stream;
    node;
    player;
    feed;
    rate;
    partials;
    partialGapS;
    nextPartialAt;
    lastPartialWall;
    /** set by the page: fed from a clip (startFromAudio) rather than captured */
    media;
    /** set by the page: listening to a browser tab */
    tab;
    recordAudio;
    maxFinals;
    onFinal;
    constructor(asr, { language = null, mode = "verbatim", timestamps = false, recordAudio = false, maxFinals = 40, onFinal = null, onUpdate, onLevel, onFrame }) {
        this.asr = asr;
        this.language = language;
        this.mode = mode;
        this.timestamps = timestamps;
        this.recordAudio = Boolean(recordAudio);
        this.maxFinals = Math.max(0, maxFinals);
        this.onFinal = onFinal;
        this.onUpdate = onUpdate;
        this.onLevel = onLevel;
        this.onFrame = onFrame;
        this.finals = [];
        this.recording = [];
        this.total = 0; // samples received
        this.carry = new Float32Array(0);
        this.preroll = [];
        this.noise = [];
        this.noiseFloor = 0;
        this.noiseSortTick = 0;
        this.lastTokenEmitAt = 0;
        this.seg = null; // { frames: Float32Array[], start, speech, silence, lastPartialAt }
        this.queue = []; // utterances awaiting their final transcription: { audio, start, partial, continuing }
        this.tentative = "";
        this.prevPartialText = "";
        this.lockedPrefix = "";
        this.speculativeTail = "";
        this.busy = false;
        this.level = 0;
        this.latencyMs = 0;
        this.continuing = false;
        this.segId = 0;
        this.lastDecodedSeg = null;
        this.contextTail = [];
    }
    /**
     * Must be called synchronously from a user gesture (iOS keeps late AudioContexts suspended).
     * tab: listen to another browser tab instead of the microphone (Chrome and Edge on desktop: the share dialog
     * offers "Also share tab audio"); onEnded is called if the user stops sharing. deviceId: which microphone
     * (the default if absent or no longer there).
     */
    async start({ tab = false, onEnded, deviceId = null, noiseCleanup = true, mic = true, system = false, echoCancellation = false } = {}) {
        const wantMic = Boolean(mic && !tab);
        const wantSystem = Boolean(system || tab);
        if (!wantMic && !wantSystem) {
            throw new Error("Enable Record Microphone Sound or Record Device Sound in Settings -> Smart.");
        }
        this.ctx = new AudioContext();
        this.ctx.resume();
        this.streams = [];

        const captureMic = async () => {
            const audio = { echoCancellation, noiseSuppression: false, autoGainControl: false };
            try {
                return await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
            } catch (e) {
                if (echoCancellation === "all") {
                    return await navigator.mediaDevices.getUserMedia({
                        audio: deviceId ? { ...audio, echoCancellation: true, deviceId: { exact: deviceId } } : { ...audio, echoCancellation: true }
                    });
                }
                const name = e.name;
                if (!deviceId || (name !== "OverconstrainedError" && name !== "NotFoundError")) throw e;
                return await navigator.mediaDevices.getUserMedia({ audio });
            }
        };

        const captureSystem = async () => {
            const opts = {
                video: true,
                audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
                selfBrowserSurface: "exclude", systemAudio: "include", surfaceSwitching: "include",
            };
            const s = await navigator.mediaDevices.getDisplayMedia(opts);
            const track = s.getAudioTracks()[0];
            if (!track) {
                s.getTracks().forEach((t) => t.stop());
                throw new Error("No system audio track available.");
            }
            s.getVideoTracks().forEach((t) => t.stop());
            track.onended = () => onEnded?.();
            return s;
        };

        const micStream = wantMic ? await captureMic() : null;
        const sysStream = wantSystem ? await captureSystem() : null;
        if (micStream) this.streams.push(micStream);
        if (sysStream) this.streams.push(sysStream);
        this.stream = micStream || sysStream;

        const workletUrl = new URL("./capture-worklet.js", import.meta.url).href;
        await this.ctx.audioWorklet.addModule(workletUrl);
        this.node = new AudioWorkletNode(this.ctx, "capture");
        const resample = makeResampler(this.ctx.sampleRate);
        this.node.port.onmessage = (e) => this.ingest(resample(e.data));

        const mixer = this.ctx.createGain();
        mixer.gain.value = 1.0;
        if (micStream) this.ctx.createMediaStreamSource(micStream).connect(mixer);
        if (sysStream) this.ctx.createMediaStreamSource(sysStream).connect(mixer);
        mixer.connect(this.node);
        // Zero-gain termination guarantees live mic input never leaks to PA outputs
        const silent = this.ctx.createGain();
        silent.gain.value = 0;
        this.node.connect(silent);
        silent.connect(this.ctx.destination);
        this.running = true;
        // iOS can suspend/interrupt the context when the mic session starts; keep nudging it back
        const nudge = () => this.running && this.ctx.state !== "running" && this.ctx.resume().catch(() => { }); // ctx: set above
        this.ctx.onstatechange = nudge;
        nudge();
    }
    /** Feed a 16 kHz clip instead of the microphone, playing it as it goes, at `rate` times real time. The audio
     * fed follows what is heard: the player's position while it plays, a clock if the browser blocks playback. */
    async startFromAudio(clip, { onEnded, rate = 1 } = {}) {
        this.running = true;
        this.rate = rate;
        const player = (this.player = new Audio(URL.createObjectURL(wavBlob(clip))));
        player.preservesPitch = true;
        player.playbackRate = rate;
        player.play().catch(() => { });
        let fed = 0, clock = 0, last = performance.now();
        this.feed = setInterval(() => {
            const now = performance.now();
            clock += ((now - last) / 1000) * this.rate;
            last = now; // rate: set above
            const playing = !player.paused && player.currentTime > 0;
            if (playing)
                clock = player.currentTime;
            const due = Math.min(clip.length, Math.floor((player.ended ? Infinity : clock) * SAMPLE_RATE));
            if (due > fed) {
                this.ingest(clip.slice(fed, due));
                fed = due;
            }
            if (fed >= clip.length) {
                clearInterval(this.feed);
                onEnded?.();
            }
        }, 50);
    }
    /** Media only: play faster or slower from now on. */
    setRate(rate) {
        this.rate = rate;
        if (this.player)
            this.player.playbackRate = rate;
    }
    /** Snapshot for a status line: what the session has heard and done so far. */
    debug() {
        return {
            heard: this.total / SAMPLE_RATE,
            ctx: this.ctx?.state,
            rate: this.ctx?.sampleRate,
            inSpeech: !!this.seg,
            segSeconds: this.seg ? this.segLength() / SAMPLE_RATE : 0,
            partials: this.partials || 0,
            partialGapS: this.partialGapS,
            queued: this.queue.length,
            finals: this.finals.length,
            busy: this.busy,
            level: this.level,
        };
    }
    ingest(pcm) {
        if (!this.running || this.paused)
            return;
        if (this.recordAudio)
            this.recording.push(pcm);
        let peak = 0;
        for (const v of pcm)
            peak = Math.max(peak, Math.abs(v));
        this.level = 0.7 * this.level + 0.3 * peak;
        this.onLevel?.(this.level);
        const data = concat([this.carry, pcm]);
        let o = 0;
        for (; o + FRAME <= data.length; o += FRAME)
            this.frame(data.subarray(o, o + FRAME).slice());
        this.carry = data.slice(o);
        if (this.seg && this.segLength() >= MAX_SEGMENT)
            this.forceSplit();
        this.pump();
    }
    frame(f) {
        const e = rms(f);
        if (!this.seg || !this.noise.length) {
            this.noise.push(e);
            if (this.noise.length > NOISE_HISTORY)
                this.noise.shift();
            if (++this.noiseSortTick >= 5 || this.noise.length <= 10) {
                this.noiseSortTick = 0;
                this.noiseFloor = [...this.noise].sort((a, b) => a - b)[Math.floor(this.noise.length * 0.1)] || 0;
            }
        }
        const floor = this.noiseFloor;
        const speech = e > Math.max(MIN_SPEECH_RMS, 3 * floor);
        const pos = this.total;
        this.total += FRAME;
        this.onFrame?.(pos / SAMPLE_RATE, e, speech, f);
        if (!this.seg) {
            if (speech) {
                const frames = [...this.preroll, f];
                this.seg = { frames, start: pos + FRAME - frames.length * FRAME, speech: 1, silence: 0, lastPartialAt: 0, id: ++this.segId };
                this.preroll = [];
            }
            else {
                this.preroll.push(f);
                if (this.preroll.length > PREROLL_FRAMES)
                    this.preroll.shift();
            }
            return;
        }
        this.seg.frames.push(f);
        if (speech) {
            this.seg.speech++;
            this.seg.silence = 0;
        }
        else if (++this.seg.silence >= END_SILENCE_FRAMES)
            this.endSegment();
    }
    segLength() { return this.seg.frames.length * FRAME; } // only while an utterance is open
    /** End current utterance cleanly; reuse already-decoded partial result when trailing frames were pure silence. */
    endSegment() {
        const s = this.seg;
        if (!s)
            return;
        this.seg = null;
        if (s.speech >= MIN_SPEECH_FRAMES) {
            const cached = this.lastDecodedSeg && this.lastDecodedSeg.id === s.id && this.lastDecodedSeg.speech === s.speech ? this.lastDecodedSeg.result : null;
            this.queue.push({ audio: concat(s.frames), start: s.start, partial: this.tentative, partialSeg: this.tentativeSeg, continuing: this.continuing, cached });
        }
        this.tentative = "";
        this.prevPartialText = "";
        this.lockedPrefix = "";
        this.speculativeTail = "";
        this.tentativeSeg = null;
        this.lastDecodedSeg = null;
    }
    /** Over-long utterance: commit up to the quietest 0.1 s in the 5 s..2 s before the end. */
    forceSplit() {
        const s = this.seg;
        if (!s)
            return;
        const audio = concat(s.frames);
        const win = 1600;
        let best = Infinity, split = audio.length - SPLIT_SEARCH[1];
        for (let i = audio.length - SPLIT_SEARCH[0]; i + win <= audio.length - SPLIT_SEARCH[1]; i += 160) {
            const e = rms(audio, i, i + win);
            if (e < best) {
                best = e;
                split = i + win / 2;
            }
        }
        split = Math.floor(split / FRAME) * FRAME;
        const canReuseSplitCache =
            this.lastDecodedSeg &&
            this.lastDecodedSeg.id === s.id &&
            this.lastDecodedSeg.speech >= Math.floor(s.speech * 0.78) &&
            this.lastDecodedSeg.result?.text
                ? this.lastDecodedSeg.result
                : null;
        this.queue.push({ audio: audio.slice(0, split), start: s.start, partial: this.tentative, partialSeg: this.tentativeSeg, continuing: this.continuing, forced: true, cached: canReuseSplitCache });
        const restFrames = s.frames.slice(split / FRAME);
        this.seg = { frames: restFrames, start: s.start + split, speech: restFrames.length, silence: 0, lastPartialAt: 0, id: ++this.segId };
        this.tentative = "";
        this.prevPartialText = "";
        this.lockedPrefix = "";
        this.speculativeTail = "";
        this.tentativeSeg = null;
        this.lastDecodedSeg = null;
    }
    buildContextAudio(audio, startSample) {
        if (!this.contextTail.length || audio.length >= 2.2 * SAMPLE_RATE || this.queue.length > 0 || this.latencyMs > 320 || (this.ewmaRtf || 0) > 0.55) {
            return { audio, leftWordCount: 0, leftNorm: [] };
        }
        const lastEnd = this.contextTail[this.contextTail.length - 1].endSample;
        if (startSample - lastEnd > 10 * SAMPLE_RATE) {
            this.contextTail = [];
            return { audio, leftWordCount: 0, leftNorm: [] };
        }
        const leftAudios = this.contextTail.map((t) => t.audio);
        const leftWords = this.contextTail.flatMap((t) => t.words);
        return {
            audio: concat([...leftAudios, audio]),
            leftWordCount: leftWords.length,
            leftNorm: leftWords.map(normCtxWord).filter(Boolean)
        };
    }
    pushContextTail(audio, text, endSample) {
        const words = String(text || "").trim().split(/\s+/).filter(Boolean);
        if (!words.length || !audio.length) return;
        const maxKeep = Math.round(1.8 * SAMPLE_RATE);
        const keptAudio = audio.length > maxKeep ? audio.subarray(audio.length - maxKeep) : audio;
        this.contextTail.push({ audio: keptAudio, words, endSample });
        while (this.contextTail.length > 1 || this.contextTail.reduce((a, b) => a + b.audio.length, 0) > maxKeep) {
            this.contextTail.shift();
        }
    }
    async pump() {
        if (this.busy || !this.running)
            return;
        this.busy = true;
        try {
            for (;;) {
                if (!this.running || this.stopping) break;
                if (this.queue.length) {
                    // Scripture-first live-head catch-up: shed older un-decoded commentary so GPU stays within ~1-2s of current speech.
                    let queuedSamples = this.queue.reduce((a, q) => a + q.audio.length, 0);
                    let skippedGap = false;
                    while (this.queue.length > 1) {
                        const stale = this.queue.shift();
                        queuedSamples -= stale.audio.length;
                        if (stale.partial && hasScriptureOrNavCue(stale.partial)) {
                            const promoted = this.segment({ text: stale.partial, words: undefined }, stale.start, stale.audio.length, stale.continuing);
                            if (promoted) this.pushFinalSegment(promoted);
                        }
                        skippedGap = true;
                    }
                    if (skippedGap) {
                        this.contextTail = [];
                        this.continuing = false;
                        this.emit();
                    }
                    const nextSeg = this.queue[0];
                    // If under sustained load on a forced split whose partial already streamed >1 word without timestamps, skip redundant 2x decode.
                    if (!nextSeg.cached && nextSeg.forced && !this.timestamps && (this.ewmaRtf || 0) > 0.78 && nextSeg.partial && nextSeg.partial.trim().split(/\s+/).length >= 2) {
                        nextSeg.cached = { text: nextSeg.partial, words: undefined };
                    }
                    try {
                        await this.commit(nextSeg);
                    } finally {
                        this.queue.shift();
                    }
                    if (!this.running || this.paused || this.stopping) break;
                }
                else if (this.seg && (this.ewmaRtf || 0) <= 0.45 && this.seg.speech >= MIN_SPEECH_FRAMES && this.segLength() - this.seg.lastPartialAt >= PARTIAL_EVERY &&
                    performance.now() >= (this.nextPartialAt || 0)) {
                    const s = this.seg;
                    s.lastPartialAt = this.segLength();
                    const t0 = performance.now();
                    const speechAtStart = s.speech;
                    const rawAudio = concat(s.frames);
                    // Clamp partial decode to trailing 2.6s live head so latency never grows unbounded
                    const audio = rawAudio.length > MAX_LIVE_LAG_SAMPLES ? rawAudio.subarray(rawAudio.length - MAX_LIVE_LAG_SAMPLES) : rawAudio;
                    // Keep partials lean (no prepended context tail) so GPU never stalls behind live preaching
                    const r = await this.asr.transcribeChunk(audio, {
                        language: this.language,
                        mode: this.mode,
                        timestamps: this.timestamps,
                        onToken: (tokText) => {
                            if (this.running && !this.stopping && this.seg === s) {
                                this.tentative = this.continuing ? decapitalize(tokText) : tokText;
                                const now = performance.now();
                                if (now - this.lastTokenEmitAt >= 120) {
                                    this.lastTokenEmitAt = now;
                                    this.emit();
                                }
                            }
                        }
                    });
                    if (!this.running || this.paused || this.stopping) break;
                    this.latencyMs = performance.now() - t0;
                    const audioMs = Math.max(250, (audio.length / SAMPLE_RATE) * 1000);
                    this.ewmaRtf = 0.7 * (this.ewmaRtf || 0.45) + 0.3 * (this.latencyMs / audioMs);
                    this.partials = (this.partials || 0) + 1;
                    // Cap partial backoff at 1.8s so transient GPU spikes never stall live partials indefinitely
                    const busyMs = ["features", "encoder", "decoder", "align"].reduce((a, k) => a + (r.timing?.[k] || 0), 0) || this.latencyMs;
                    this.nextPartialAt = performance.now() + Math.min(1800, Math.max(240, (busyMs * (1 - PARTIAL_DUTY)) / PARTIAL_DUTY));
                    this.partialGapS = this.lastPartialWall ? (performance.now() - this.lastPartialWall) / 1000 : null;
                    this.lastPartialWall = performance.now();
                    if (this.seg === s) {
                        const strippedResult = { ...r, text: r.text, words: undefined };
                        this.lastDecodedSeg = { id: s.id, speech: speechAtStart, result: strippedResult };
                        const nextText = this.continuing ? decapitalize(r.text) : r.text;
                        const agreement = computeStableAgreement(this.prevPartialText, nextText);
                        this.prevPartialText = nextText;
                        this.lockedPrefix = agreement.lockedPrefix;
                        this.speculativeTail = agreement.speculativeTail;
                        this.tentative = nextText;
                        this.tentativeSeg = this.segment(strippedResult, s.start, audio.length, this.continuing);
                    }
                    this.emit();
                }
                else
                    break;
            }
        }
        catch (e) {
            console.error(e);
            this.onUpdate({ finals: this.finals, tentative: "", error: e });
        }
        finally {
            this.busy = false;
        }
        if (this.stopping && !this.queue.length)
            this.finish();
    }
    pushFinalSegment(seg) {
        if (!seg) return;
        this.onFinal?.(seg);
        if (this.maxFinals > 0) {
            this.finals.push(seg);
            if (this.finals.length > this.maxFinals) this.finals.splice(0, this.finals.length - this.maxFinals);
        }
    }
    async commit(u) {
        if (u.cached && !this.timestamps) {
            const seg = this.segment(u.cached, u.start, u.audio.length, u.continuing);
            if (seg) {
                this.pushFinalSegment(seg);
                this.continuing = u.forced && !endsSentence(seg.text);
                this.pushContextTail(u.audio, seg.text, u.start + u.audio.length);
            }
            this.emit();
            return;
        }
        const t0 = performance.now();
        const ctx = this.buildContextAudio(u.audio, u.start);
        const r = await this.asr.transcribeChunk(ctx.audio, { language: this.language, mode: this.mode, timestamps: this.timestamps });
        if (!this.running || this.paused || this.stopping) return;
        this.latencyMs = performance.now() - t0;
        const commitAudioMs = Math.max(250, (u.audio.length / SAMPLE_RATE) * 1000);
        this.ewmaRtf = 0.7 * (this.ewmaRtf || 0.45) + 0.3 * (this.latencyMs / commitAudioMs);
        const strippedText = ctx.leftWordCount ? stripContextWords(r.text, ctx.leftWordCount, ctx.leftNorm) : r.text;
        const seg = this.segment({ ...r, text: strippedText, words: undefined }, u.start, u.audio.length, u.continuing);
        if (seg) {
            this.pushFinalSegment(seg);
            this.continuing = u.forced && !endsSentence(seg.text);
            this.pushContextTail(u.audio, seg.text, u.start + u.audio.length);
        }
        this.emit();
    }
    /** A transcribed utterance as {start, end, text, words} in session seconds (null if nothing was said). */
    segment(r, startSample, samples, continuing) {
        if (!r.text)
            return null;
        const start = startSample / SAMPLE_RATE;
        const words = (r.words || []).map((w) => ({ ...w, start: w.start + start, end: w.end + start }));
        let text = r.text;
        if (continuing) {
            text = decapitalize(text);
            if (words[0])
                words[0].text = decapitalize(words[0].text);
        }
        return { start, end: start + samples / SAMPLE_RATE, text, words };
    }
    emit() {
        // queued utterances show their last partial until their final arrives
        const pending = this.queue.map((u) => u.partial).filter(Boolean);
        const pendingSegs = [...this.queue.map((u) => u.partialSeg), this.tentativeSeg].filter((s) => Boolean(s));
        const tentative = [...pending, this.tentative].filter(Boolean).join(" ");
        const lockedPrefix = [...pending, this.lockedPrefix].filter(Boolean).join(" ");
        this.onUpdate({ finals: this.finals, tentative, lockedPrefix, speculativeTail: this.speculativeTail, pending: pendingSegs, latencyMs: this.latencyMs });
    }
    /** The recorded audio between two times (s), e.g. to take a voice print of a committed sentence. */
    audioRange(t0, t1) {
        const a = Math.max(0, Math.floor(t0 * SAMPLE_RATE)), b = Math.floor(t1 * SAMPLE_RATE), out = new Float32Array(Math.max(0, b - a));
        let pos = 0;
        for (const c of this.recording) {
            const lo = Math.max(a, pos), hi = Math.min(b, pos + c.length);
            if (hi > lo)
                out.set(c.subarray(lo - pos, hi - pos), lo - a);
            pos += c.length;
            if (pos >= b)
                break;
        }
        return out;
    }
    pause() {
        this.paused = true;
        this.queue = [];
        this.seg = null;
        this.contextTail = [];
        this.tentative = "";
        this.prevPartialText = "";
        this.lockedPrefix = "";
        this.speculativeTail = "";
        this.tentativeSeg = null;
        this.lastDecodedSeg = null;
        this.streams?.forEach((s) => s.getTracks().forEach((t) => { t.enabled = false; }));
        this.stream?.getTracks().forEach((t) => { t.enabled = false; });
        this.ctx?.suspend().catch(() => { });
        this.emit();
    }
    resume() {
        this.paused = false;
        this.streams?.forEach((s) => s.getTracks().forEach((t) => { t.enabled = true; }));
        this.stream?.getTracks().forEach((t) => { t.enabled = true; });
        this.ctx?.resume().catch(() => { });
    }
    /** Stop capturing and drop any queued frames immediately so pause/stop cannot emit delayed text. */
    stop() {
        this.running = false;
        this.stopping = true;
        this.paused = false;
        this.queue = [];
        this.seg = null;
        this.tentative = "";
        this.prevPartialText = "";
        this.lockedPrefix = "";
        this.speculativeTail = "";
        this.tentativeSeg = null;
        this.lastDecodedSeg = null;
        this.contextTail = [];
        clearInterval(this.feed);
        this.player?.pause();
        this.node?.disconnect();
        this.streams?.forEach((s) => s.getTracks().forEach((t) => { t.enabled = false; t.stop(); }));
        this.streams = [];
        this.stream?.getTracks().forEach((t) => { t.enabled = false; t.stop(); });
        this.ctx?.close().catch(() => { });
        const recorded = this.recording.length ? concat(this.recording) : new Float32Array(0);
        const finals = this.finals.slice();
        this.recording = [];
        this.finals = [];
        return Promise.resolve({ finals, audio: recorded });
    }
    finish() {
        if (!this.resolveStop)
            return;
        const r = this.resolveStop;
        this.resolveStop = null;
        this.onUpdate({ finals: this.finals, tentative: "", latencyMs: this.latencyMs });
        const recorded = this.recording.length ? concat(this.recording) : new Float32Array(0);
        const finals = this.finals.slice();
        this.recording = [];
        this.finals = [];
        r({ finals, audio: recorded });
    }
}
/** 16-bit PCM WAV for playback/download of the live recording. */
export function wavBlob(audio) {
    const buf = new ArrayBuffer(44 + audio.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF");
    v.setUint32(4, 36 + audio.length * 2, true);
    w(8, "WAVE");
    w(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, SAMPLE_RATE, true);
    v.setUint32(28, SAMPLE_RATE * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    w(36, "data");
    v.setUint32(40, audio.length * 2, true);
    for (let i = 0; i < audio.length; i++)
        v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 0x7fff, true);
    return new Blob([buf], { type: "audio/wav" });
}

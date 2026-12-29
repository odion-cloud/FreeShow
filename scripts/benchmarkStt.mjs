/**
 * FreeShow AI v2 Ear Benchmark & Verification Harness
 *
 * Usage:
 *   node scripts/benchmarkStt.mjs
 *   node scripts/benchmarkStt.mjs --wav path/to/sermon.wav --ref "expected transcript..."
 */
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"

const require = createRequire(import.meta.url)

function computeWer(reference, hypothesis) {
    const normalize = (s) =>
        s
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s]/gu, " ")
            .trim()
            .split(/\s+/)
            .filter(Boolean)

    const r = normalize(reference)
    const h = normalize(hypothesis)
    if (!r.length) return h.length ? 1 : 0

    const dp = Array.from({ length: r.length + 1 }, () => new Array(h.length + 1).fill(0))
    for (let i = 0; i <= r.length; i++) dp[i][0] = i
    for (let j = 0; j <= h.length; j++) dp[0][j] = j
    for (let i = 1; i <= r.length; i++) {
        for (let j = 1; j <= h.length; j++) {
            const cost = r[i - 1] === h[j - 1] ? 0 : 1
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
        }
    }
    return dp[r.length][h.length] / r.length
}

function readWavPcm16Mono16k(filePath) {
    const buf = fs.readFileSync(filePath)
    if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
        throw new Error(`Invalid WAV header: ${filePath}`)
    }
    let offset = 12
    let sampleRate = 16000
    let numChannels = 1
    let bitsPerSample = 16
    let dataOffset = -1
    let dataSize = 0

    while (offset + 8 <= buf.length) {
        const chunkId = buf.toString("ascii", offset, offset + 4)
        const chunkSize = buf.readUInt32LE(offset + 4)
        if (chunkId === "fmt ") {
            numChannels = buf.readUInt16LE(offset + 10)
            sampleRate = buf.readUInt32LE(offset + 12)
            bitsPerSample = buf.readUInt16LE(offset + 22)
        } else if (chunkId === "data") {
            dataOffset = offset + 8
            dataSize = Math.min(chunkSize, buf.length - dataOffset)
            break
        }
        offset += 8 + chunkSize + (chunkSize % 2)
    }

    if (dataOffset < 0 || bitsPerSample !== 16) {
        throw new Error(`Unsupported WAV format (${bitsPerSample}-bit) in ${filePath}`)
    }

    const totalFrames = Math.floor(dataSize / (2 * numChannels))
    const samples = new Float32Array(totalFrames)
    for (let i = 0; i < totalFrames; i++) {
        let sum = 0
        for (let ch = 0; ch < numChannels; ch++) {
            sum += buf.readInt16LE(dataOffset + (i * numChannels + ch) * 2) / 32768
        }
        samples[i] = sum / numChannels
    }
    return { sampleRate, samples, durationSec: totalFrames / sampleRate }
}

function getFreeShowBinDir() {
    if (process.platform === "win32") {
        return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "freeshow", "bin")
    }
    if (process.platform === "darwin") {
        return path.join(os.homedir(), "Library", "Application Support", "freeshow", "bin")
    }
    return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "freeshow", "bin")
}

function benchmarkFirResampler() {
    const inputRate = 48000
    const outputRate = 16000
    const durationSec = 10
    const input = new Float32Array(inputRate * durationSec)
    for (let i = 0; i < input.length; i++) {
        input[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / inputRate) + 0.25 * Math.sin((2 * Math.PI * 1000 * i) / inputRate)
    }

    const ratio = inputRate / outputRate
    const halfWidth = 12
    const cutoff = Math.min(0.45, 0.45 / ratio)
    const kernel = new Float32Array(halfWidth * 2 + 1)
    let sum = 0
    for (let k = -halfWidth; k <= halfWidth; k++) {
        const idx = k + halfWidth
        const sinc = k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k)
        const hann = 0.54 - 0.46 * Math.cos((2 * Math.PI * idx) / (kernel.length - 1))
        kernel[idx] = sinc * hann
        sum += kernel[idx]
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum

    const t0 = performance.now()
    const outLen = Math.floor(input.length / ratio)
    const out = new Float32Array(outLen)
    for (let o = 0; o < outLen; o++) {
        const center = Math.round(o * ratio)
        let acc = 0
        for (let k = -halfWidth; k <= halfWidth; k++) {
            const p = center + k
            if (p >= 0 && p < input.length) acc += input[p] * kernel[k + halfWidth]
        }
        out[o] = acc
    }
    const elapsedMs = performance.now() - t0
    console.log(`[DSP] 48kHz -> 16kHz 25-tap FIR resampled ${durationSec}s audio in ${elapsedMs.toFixed(2)}ms (${((durationSec * 1000) / elapsedMs).toFixed(0)}x real-time)`)
}

function getFixtures() {
    const args = process.argv.slice(2)
    const wavIdx = args.indexOf("--wav")
    const refIdx = args.indexOf("--ref")
    const dirIdx = args.indexOf("--dir")

    const fixtures = []
    if (wavIdx !== -1 && args[wavIdx + 1]) {
        fixtures.push({
            name: path.basename(args[wavIdx + 1]),
            wav: path.resolve(args[wavIdx + 1]),
            ref: refIdx !== -1 ? args[refIdx + 1] || "" : ""
        })
        return fixtures
    }

    const searchDirs = [
        dirIdx !== -1 && args[dirIdx + 1] ? path.resolve(args[dirIdx + 1]) : null,
        path.resolve("benchmarks/audio")
    ].filter(Boolean)

    for (const dir of searchDirs) {
        if (!fs.existsSync(dir)) continue
        for (const entry of fs.readdirSync(dir)) {
            if (!entry.toLowerCase().endsWith(".wav") || entry.toLowerCase() === "8k.wav") continue
            const wavPath = path.join(dir, entry)
            const txtPath = wavPath.replace(/\.wav$/i, ".txt")
            fixtures.push({
                name: entry,
                wav: wavPath,
                ref: fs.existsSync(txtPath) ? fs.readFileSync(txtPath, "utf8").trim() : ""
            })
        }
        if (fixtures.length) break
    }

    const benchWav = path.resolve("../earshot/app/assets/bench.wav")
    if (!fixtures.length && fs.existsSync(benchWav)) {
        fixtures.push({ name: "earshot-bench.wav", wav: benchWav, ref: "" })
    }
    return fixtures
}

function checkRuntimeInventory(binDir) {
    const pastorDir = path.resolve("benchmarks/audio")
    const pastorWavs = fs.existsSync(pastorDir) ? fs.readdirSync(pastorDir).filter((f) => f.toLowerCase().endsWith(".wav")) : []
    console.log(`[Phase 0 Inventory] Custom Pastor WAVs (benchmarks/audio/*.wav): ${pastorWavs.length ? pastorWavs.join(", ") : "NONE YET — drop 10-min sermon .wav + .txt here for Phase 1B"}`)
    console.log(`[Phase 0 Inventory] Bin directory checked: ${binDir}`)
}

async function benchmarkTstt(binDir, fixtures) {
    const assetDir = fs.existsSync(path.join(binDir, "tstt", "tstt-wasm.mjs")) ? path.join(binDir, "tstt") : path.resolve("public/assets/tstt")
    if (!fs.existsSync(path.join(assetDir, "tstt-wasm.mjs"))) return

    const { pickVariant, TsttWasm } = await import(pathToFileURL(path.join(assetDir, "tstt-wasm.mjs")).href)
    const variant = pickVariant() || "simd128"

    const candidates = [
        { id: "tstt cohere-nano-q4 (257 MB)", file: path.join(binDir, "stt-models", "cohere-nano-q4", "cohere_nano.q4.tstt"), cohere: true },
        { id: "tstt cohere-nano-q8 (446 MB)", file: path.join(binDir, "stt-models", "cohere-nano-q8", "cohere_nano.q8.tstt"), cohere: true },
        { id: "tstt accurate-110m (117 MB)", file: path.join(binDir, "stt-models", "tstt-accurate", "accurate.q8.tstt"), cohere: false },
        { id: "tstt tiny-ctc (14 MB)", file: path.join(binDir, "stt-models", "tstt-tiny", "tiny.q8.tstt"), cohere: false }
    ]

    for (const m of candidates) {
        if (!fs.existsSync(m.file)) {
            console.log(`[SKIP] ${m.id}: not downloaded at ${m.file}`)
            continue
        }
        const wasmFile = path.join(assetDir, m.cohere ? `tstt-lib-cohere-${variant}-mt.wasm` : `tstt-lib-${variant}-mt.wasm`)
        if (!fs.existsSync(wasmFile)) continue

        console.log(`\n=== Benchmarking ${m.id} ===`)
        const workers = []
        const newWorker = () => {
            const w = new Worker(pathToFileURL(path.join(assetDir, "tstt-thread.mjs")))
            workers.push(w)
            const o = { onmessage: null, onerror: null, postMessage: (msg) => w.postMessage(msg), terminate: () => w.terminate() }
            w.on("message", (data) => o.onmessage?.({ data }))
            w.on("error", (err) => o.onerror?.(err))
            return o
        }
        const eng = await TsttWasm.create(fs.readFileSync(wasmFile), { threads: Math.min(4, os.cpus().length), newWorker })
        try {
            const tl = performance.now()
            await eng.loadAsync(fs.readFileSync(m.file))
            if (m.cohere) {
                eng.setLanguage("en")
                eng.setMode("clean")
            }
            console.log(`  Loaded in ${(performance.now() - tl).toFixed(1)}ms | threads=${eng.threads()}`)
            for (const fx of fixtures) {
                const { samples, durationSec } = readWavPcm16Mono16k(fx.wav)
                const t0 = performance.now()
                const text = eng.transcribe(samples).trim()
                const elapsedSec = (performance.now() - t0) / 1000
                const rtf = elapsedSec / durationSec
                const wer = fx.ref ? `${(computeWer(fx.ref, text) * 100).toFixed(1)}%` : "n/a"
                console.log(`  ${fx.name} (${durationSec.toFixed(2)}s): RTF=${rtf.toFixed(3)} (${(1 / Math.max(rtf, 1e-6)).toFixed(1)}x RT) | WER=${wer}`)
                console.log(`    -> "${text}"`)
            }
        } finally {
            eng.destroy()
            for (const w of workers) await w.terminate().catch(() => {})
        }
    }
}

async function main() {
    benchmarkFirResampler()
    const binDir = getFreeShowBinDir()
    checkRuntimeInventory(binDir)
    const fixtures = getFixtures()
    if (!fixtures.length) {
        console.log("[SKIP] No WAV fixtures found. Pass --wav file.wav --ref 'ground truth'.")
        return
    }

    await benchmarkSherpa(binDir, fixtures)
    await benchmarkTstt(binDir, fixtures)
    process.exit(0)
}

async function benchmarkSherpa(binDir, fixtures) {
    let sherpa
    try {
        sherpa = require(path.resolve("node_modules/sherpa-onnx-node"))
    } catch {
        console.log("[SKIP] sherpa-onnx-node not installed")
        return
    }

    const findSherpaDir = (id, legacyRel) => {
        const pkgDir = path.join(binDir, "stt-models", id)
        if (fs.existsSync(pkgDir)) return pkgDir
        const legacyDir = path.resolve("_backup_legacy_ai/models/voice_models/sherpa", legacyRel)
        return fs.existsSync(legacyDir) ? legacyDir : null
    }

    const krokoDir = findSherpaDir("sherpa-zipformer-kroko", "zipformer/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06")
    if (krokoDir && fs.existsSync(path.join(krokoDir, "encoder.onnx"))) {
        console.log("\n=== Benchmarking sherpa-zipformer-kroko (threads=2) ===")
        const tl = performance.now()
        const rec = new sherpa.OnlineRecognizer({
            featConfig: { sampleRate: 16000, featureDim: 80 },
            modelConfig: {
                transducer: {
                    encoder: path.join(krokoDir, "encoder.onnx"),
                    decoder: path.join(krokoDir, "decoder.onnx"),
                    joiner: path.join(krokoDir, "joiner.onnx")
                },
                tokens: path.join(krokoDir, "tokens.txt"),
                numThreads: 2,
                provider: "cpu",
                debug: 0
            },
            decodingMethod: "greedy_search",
            enableEndpoint: 1,
            rule1MinTrailingSilence: 1.0,
            rule2MinTrailingSilence: 0.42
        })
        console.log(`  Loaded in ${(performance.now() - tl).toFixed(1)}ms | threads=2`)
        for (const fx of fixtures) {
            const { samples, durationSec } = readWavPcm16Mono16k(fx.wav)
            const s = rec.createStream()
            const t0 = performance.now()
            let firstTokMs = -1
            for (let off = 0; off < samples.length; off += 1600) {
                s.acceptWaveform({ sampleRate: 16000, samples: samples.subarray(off, Math.min(samples.length, off + 1600)) })
                while (rec.isReady(s)) rec.decode(s)
                if (firstTokMs < 0 && rec.getResult(s).text.trim()) firstTokMs = performance.now() - t0
            }
            s.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(Math.round(0.48 * 16000)) })
            s.inputFinished()
            while (rec.isReady(s)) rec.decode(s)
            const text = rec.getResult(s).text.trim()
            const elapsedSec = (performance.now() - t0) / 1000
            const rtf = elapsedSec / durationSec
            const wer = fx.ref ? `${(computeWer(fx.ref, text) * 100).toFixed(1)}%` : "n/a"
            console.log(`  ${fx.name} (${durationSec.toFixed(2)}s): RTF=${rtf.toFixed(3)} (${(1 / Math.max(rtf, 1e-6)).toFixed(1)}x RT) | FirstTok=${firstTokMs >= 0 ? firstTokMs.toFixed(1) + "ms" : "end"} | WER=${wer}`)
            console.log(`    -> "${text}"`)
        }
    }

    const svDir = findSherpaDir("sherpa-sensevoice-int8", "sensevoice/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09")
    if (svDir && fs.existsSync(path.join(svDir, "model.int8.onnx"))) {
        console.log("\n=== Benchmarking sherpa-sensevoice-int8 (threads=4) ===")
        const tl = performance.now()
        const threads = Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2) || 2))
        const rec = new sherpa.OfflineRecognizer({
            featConfig: { sampleRate: 16000, featureDim: 80 },
            modelConfig: {
                senseVoice: { model: path.join(svDir, "model.int8.onnx"), language: "en", useInverseTextNormalization: 1 },
                tokens: path.join(svDir, "tokens.txt"),
                numThreads: threads,
                provider: "cpu",
                debug: 0
            }
        })
        console.log(`  Loaded in ${(performance.now() - tl).toFixed(1)}ms | threads=${threads}`)
        for (const fx of fixtures) {
            const { samples, durationSec } = readWavPcm16Mono16k(fx.wav)
            const s = rec.createStream()
            const t0 = performance.now()
            s.acceptWaveform({ sampleRate: 16000, samples })
            rec.decode(s)
            const text = String(rec.getResult(s).text || "").replace(/<\|[^|>]+\|>/g, " ").replace(/\s+/g, " ").trim()
            const elapsedSec = (performance.now() - t0) / 1000
            const rtf = elapsedSec / durationSec
            const wer = fx.ref ? `${(computeWer(fx.ref, text) * 100).toFixed(1)}%` : "n/a"
            console.log(`  ${fx.name} (${durationSec.toFixed(2)}s): RTF=${rtf.toFixed(3)} (${(1 / Math.max(rtf, 1e-6)).toFixed(1)}x RT) | WER=${wer}`)
            console.log(`    -> "${text}"`)
        }
    }

    const parakeet110mDir = findSherpaDir("sherpa-parakeet-110m-ctc", "parakeet/sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8")
    const parakeet110mModel = parakeet110mDir
        ? ["model.int8.onnx", "model.onnx"].map((f) => path.join(parakeet110mDir, f)).find((p) => fs.existsSync(p))
        : null
    if (parakeet110mDir && parakeet110mModel && fs.existsSync(path.join(parakeet110mDir, "tokens.txt"))) {
        console.log("\n=== Benchmarking sherpa-parakeet-110m-ctc (threads=4) ===")
        const tl = performance.now()
        const threads = Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2) || 2))
        const rec = new sherpa.OfflineRecognizer({
            featConfig: { sampleRate: 16000, featureDim: 80 },
            modelConfig: {
                nemoCtc: { model: parakeet110mModel },
                tokens: path.join(parakeet110mDir, "tokens.txt"),
                numThreads: threads,
                provider: "cpu",
                debug: 0
            }
        })
        console.log(`  Loaded in ${(performance.now() - tl).toFixed(1)}ms | threads=${threads}`)
        for (const fx of fixtures) {
            const { samples, durationSec } = readWavPcm16Mono16k(fx.wav)
            const s = rec.createStream()
            const t0 = performance.now()
            s.acceptWaveform({ sampleRate: 16000, samples })
            rec.decode(s)
            const text = String(rec.getResult(s).text || "").replace(/\s+/g, " ").trim()
            const elapsedSec = (performance.now() - t0) / 1000
            const rtf = elapsedSec / durationSec
            const wer = fx.ref ? `${(computeWer(fx.ref, text) * 100).toFixed(1)}%` : "n/a"
            console.log(`  ${fx.name} (${durationSec.toFixed(2)}s): RTF=${rtf.toFixed(3)} (${(1 / Math.max(rtf, 1e-6)).toFixed(1)}x RT) | WER=${wer}`)
            console.log(`    -> "${text}"`)
        }
    }

    const parakeetV2Dir = findSherpaDir("sherpa-parakeet-v2-en", "parakeet/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8")
    if (parakeetV2Dir && fs.existsSync(path.join(parakeetV2Dir, "tokens.txt"))) {
        const enc = ["encoder.int8.onnx", "encoder.onnx"].map((f) => path.join(parakeetV2Dir, f)).find((p) => fs.existsSync(p))
        const dec = ["decoder.int8.onnx", "decoder.onnx"].map((f) => path.join(parakeetV2Dir, f)).find((p) => fs.existsSync(p))
        const joi = ["joiner.int8.onnx", "joiner.onnx"].map((f) => path.join(parakeetV2Dir, f)).find((p) => fs.existsSync(p))
        if (enc && dec && joi) {
            console.log("\n=== Benchmarking sherpa-parakeet-v2-en greedy_search (threads=4) ===")
            const tl = performance.now()
            const threads = Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2) || 2))
            const rec = new sherpa.OfflineRecognizer({
                featConfig: { sampleRate: 16000, featureDim: 80 },
                modelConfig: {
                    transducer: { encoder: enc, decoder: dec, joiner: joi },
                    tokens: path.join(parakeetV2Dir, "tokens.txt"),
                    numThreads: threads,
                    provider: "cpu",
                    debug: 0
                },
                decodingMethod: "greedy_search"
            })
            console.log(`  Loaded in ${(performance.now() - tl).toFixed(1)}ms | threads=${threads}`)
            for (const fx of fixtures) {
                const { samples, durationSec } = readWavPcm16Mono16k(fx.wav)
                const s = rec.createStream()
                const t0 = performance.now()
                s.acceptWaveform({ sampleRate: 16000, samples })
                rec.decode(s)
                const text = String(rec.getResult(s).text || "").replace(/\s+/g, " ").trim()
                const elapsedSec = (performance.now() - t0) / 1000
                const rtf = elapsedSec / durationSec
                const wer = fx.ref ? `${(computeWer(fx.ref, text) * 100).toFixed(1)}%` : "n/a"
                console.log(`  ${fx.name} (${durationSec.toFixed(2)}s): RTF=${rtf.toFixed(3)} (${(1 / Math.max(rtf, 1e-6)).toFixed(1)}x RT) | WER=${wer}`)
                console.log(`    -> "${text}"`)
            }
        }
    }
}

main().catch((err) => {
    console.error(err)
    process.exitCode = 1
})

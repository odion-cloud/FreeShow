import { app, net } from "electron"
import { execFile } from "child_process"
import crypto from "crypto"
import fs from "fs"
import path from "path"
import { promisify } from "util"
import zlib from "zlib"
import { ToMain } from "../../../../types/IPC/ToMain"
import { sendToMain } from "../../../IPC/main"
import { DownloadManager } from "../DownloadManager"
import { STT_MODEL_REGISTRY, type SttModelDefinition } from "./sttModelRegistry"
export { STT_MODEL_REGISTRY, type PinnedModelFile, type SttModelDefinition } from "./sttModelRegistry"

const execFileAsync = promisify(execFile)

const EARSHOT_RUNTIME_VERSION = "1.31.1-asyncify"
const EARSHOT_RUNTIME_FILES = [
    "ort.webgpu.min.mjs",
    "ort-wasm-simd-threaded.asyncify.mjs",
    "ort-wasm-simd-threaded.asyncify.wasm"
]
const EARSHOT_RUNTIME_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${EARSHOT_RUNTIME_VERSION}/dist`

const TSTT_RUNTIME_FILES = [
    "tstt-wasm.mjs",
    "tstt-thread.mjs",
    "segmenter.mjs",
    "tstt-lib-cohere-relaxed-mt.wasm",
    "tstt-lib-cohere-simd128-mt.wasm",
    "tstt-lib-relaxed-mt.wasm",
    "tstt-lib-simd128-mt.wasm"
]
const TSTT_RUNTIME_VERSION = "0.3.0"






export function isSherpaModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "sherpa"
}

export function isTsttModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "tstt"
}

export function isEarshotModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "earshot"
}

export function isAddonModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "addon"
}

export function isBrainModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "brain"
}

export function isTinyAsrModelId(modelId: string): boolean {
    return STT_MODEL_REGISTRY[modelId]?.runtime === "tinyasr"
}

export function isEarshotRuntimeReady(earshotRuntimeDir: string): boolean {
    try {
        const stamp = fs.readFileSync(path.join(earshotRuntimeDir, ".version"), "utf8").trim()
        if (stamp !== EARSHOT_RUNTIME_VERSION) return false
        return EARSHOT_RUNTIME_FILES.every((f) => fs.existsSync(path.join(earshotRuntimeDir, f)))
    } catch {
        return false
    }
}

export async function ensureEarshotRuntime(earshotRuntimeDir: string, dlm: DownloadManager, progressName = "ONNX WebGPU Runtime"): Promise<void> {
    if (isEarshotRuntimeReady(earshotRuntimeDir)) return
    fs.mkdirSync(earshotRuntimeDir, { recursive: true })
    for (const file of EARSHOT_RUNTIME_FILES) {
        const target = path.join(earshotRuntimeDir, file)
        if (!fs.existsSync(target) || fs.statSync(target).size < 1024) {
            await dlm.downloadFile(`${EARSHOT_RUNTIME_CDN}/${file}`, target, {
                onProgress: (bytes, total) => {
                    sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                        url: dlm.key,
                        name: `${progressName} (${file})`,
                        progress: bytes,
                        total: total || 21_000_000,
                        status: "downloading"
                    })
                }
            })
        }
    }
    fs.writeFileSync(path.join(earshotRuntimeDir, ".version"), EARSHOT_RUNTIME_VERSION)
}

function findBundledTsttDir(): string | null {
    const roots = [process.cwd(), app.getAppPath(), path.join(__dirname, "../../../../../..")]
    for (const root of roots) {
        const candidate = path.resolve(root, "public/assets/tstt")
        if (fs.existsSync(path.join(candidate, "tstt-wasm.mjs"))) return candidate
    }
    return null
}

export function isTsttRuntimeReady(tsttRuntimeDir: string): boolean {
    try {
        const stamp = fs.readFileSync(path.join(tsttRuntimeDir, ".version"), "utf8").trim()
        if (stamp !== TSTT_RUNTIME_VERSION) return false
        return TSTT_RUNTIME_FILES.every((f) => fs.existsSync(path.join(tsttRuntimeDir, f)))
    } catch {
        return false
    }
}

export async function ensureTsttRuntime(tsttRuntimeDir: string, dlm?: DownloadManager): Promise<void> {
    if (isTsttRuntimeReady(tsttRuntimeDir)) return
    fs.mkdirSync(tsttRuntimeDir, { recursive: true })

    const bundled = findBundledTsttDir()
    if (bundled) {
        for (const file of TSTT_RUNTIME_FILES) {
            fs.copyFileSync(path.join(bundled, file), path.join(tsttRuntimeDir, file))
        }
        fs.writeFileSync(path.join(tsttRuntimeDir, ".version"), TSTT_RUNTIME_VERSION)
        return
    }

    if (!dlm) throw new Error("Bundled tstt runtime assets missing")
    const base = "https://raw.githubusercontent.com/spelabs-ai/tstt/main/web"
    for (const file of TSTT_RUNTIME_FILES) {
        const remote = file.endsWith(".wasm") ? `${base}/wasm/${file}` : `${base}/${file.replace(".mjs", ".js")}`
        await dlm.downloadFile(remote, path.join(tsttRuntimeDir, file))
    }
    fs.writeFileSync(path.join(tsttRuntimeDir, ".version"), TSTT_RUNTIME_VERSION)
}

export class SttModelSetupManager {
    private static downloadManagers = new Map<string, DownloadManager>()
    private static inFlight = new Map<string, Promise<{ ok: true } | { ok: false; error: string }>>()

    static getDownloadManager(modelId: string) {
        let dlm = this.downloadManagers.get(modelId)
        if (!dlm) {
            const def = STT_MODEL_REGISTRY[modelId]
            dlm = new DownloadManager(modelId, def?.name || modelId)
            this.downloadManagers.set(modelId, dlm)
        }
        return dlm
    }

    static isPlatformSupported(modelId?: string): boolean {
        return !modelId || isTsttModelId(modelId) || isEarshotModelId(modelId) || isAddonModelId(modelId) || isSherpaModelId(modelId) || isBrainModelId(modelId) || isTinyAsrModelId(modelId)
    }

    static async downloadModelPackage(modelId: string, outputFolder: string, tsttRuntimeDir: string, modeHint?: string) {
        const existing = this.inFlight.get(modelId)
        if (existing) return existing

        const run = this.runDownloadModelPackage(modelId, outputFolder, tsttRuntimeDir, modeHint).finally(() => {
            if (this.inFlight.get(modelId) === run) this.inFlight.delete(modelId)
        })
        this.inFlight.set(modelId, run)
        return run
    }

    private static async runDownloadModelPackage(modelId: string, outputFolder: string, tsttRuntimeDir: string, modeHint?: string) {
        const def = STT_MODEL_REGISTRY[modelId]
        if (!def) return { ok: false as const, error: `Unknown STT model: ${modelId}` }

        const dlm = this.getDownloadManager(modelId)
        await fs.promises.mkdir(outputFolder, { recursive: true })

        sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
            url: dlm.key,
            name: dlm.name,
            progress: 0,
            total: def.totalBytes || 1,
            status: "downloading"
        })

        try {
            if (def.runtime === "brain") {
                const brainRuntimeDir = path.join(path.dirname(tsttRuntimeDir), "brain-runtime")
                await this.downloadBrainPackage(def, outputFolder, brainRuntimeDir, dlm, modeHint)
            } else if (def.runtime === "sherpa" && def.archiveUrl) {
                await this.downloadSherpaArchivePackage(def, outputFolder, dlm)
            } else if (def.runtime === "earshot" && def.earshotBaseUrl) {
                const runtimeDir = path.join(path.dirname(tsttRuntimeDir), "earshot-runtime")
                await ensureEarshotRuntime(runtimeDir, dlm, def.name)
                await this.downloadEarshotModel(def, outputFolder, dlm, modeHint)
            } else if (def.chunkedManifestUrl && def.chunkedOutputFile) {
                await this.downloadChunkedTsttModel(def, outputFolder, dlm)
                await ensureTsttRuntime(tsttRuntimeDir, dlm)
            } else {
                const exactTotal = def.files.reduce((acc, f) => acc + (f.size || 0), 0) || def.totalBytes
                let completedBytes = 0
                const digests: Record<string, string> = {}

                for (const job of def.files) {
                    const target = path.join(outputFolder, job.file)
                    if (fs.existsSync(target) && fs.statSync(target).size > 256) {
                        const fileSize = fs.statSync(target).size
                        const sizeOk = !job.size || fileSize === job.size
                        const existing = job.sha256 ? await dlm.computeSha256(target) : ""
                        if (sizeOk && (!job.sha256 || existing === job.sha256)) {
                            digests[job.file] = existing
                            completedBytes += fileSize
                            sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                                url: dlm.key,
                                name: dlm.name,
                                progress: completedBytes,
                                total: exactTotal,
                                status: "downloading"
                            })
                            continue
                        }
                        dlm.safeUnlink(target)
                    }

                    const base = completedBytes
                    await dlm.downloadFile(job.url, target, {
                        totalBytes: job.size,
                        onProgress: (bytes) => {
                            sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                                url: dlm.key,
                                name: dlm.name,
                                progress: base + bytes,
                                total: exactTotal,
                                status: "downloading"
                            })
                        }
                    })

                    const actualSize = fs.statSync(target).size
                    if (job.size && actualSize !== job.size) {
                        dlm.safeUnlink(target)
                        throw new Error(`Downloaded ${job.file} size mismatch (${actualSize} vs ${job.size})`)
                    }

                    const digest = job.sha256 ? await dlm.computeSha256(target) : ""
                    if (job.sha256 && digest !== job.sha256) {
                        dlm.safeUnlink(target)
                        throw new Error(`Downloaded ${job.file} failed checksum verification`)
                    }
                    digests[job.file] = digest
                    completedBytes = base + actualSize
                }

                if (def.runtime === "tinyasr") {
                    // Auto-decompress gzipped .tzf.gz / .tzf.bin / .onnx.gz for native Rust tinyasr::Models::load_file()
                    for (const job of def.files) {
                        const srcPath = path.join(outputFolder, job.file)
                        if (!fs.existsSync(srcPath)) continue
                        const outName = job.file.endsWith(".tzf.bin")
                            ? job.file.replace(/\.tzf\.bin$/i, ".tzf")
                            : job.file.endsWith(".gz")
                              ? job.file.slice(0, -3)
                              : ""
                        if (!outName) continue
                        const dstPath = path.join(outputFolder, outName)
                        const buf = fs.readFileSync(srcPath)
                        if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
                            fs.writeFileSync(dstPath, zlib.gunzipSync(buf))
                        } else if (!fs.existsSync(dstPath)) {
                            fs.copyFileSync(srcPath, dstPath)
                        }
                    }
                }

                await this.writeStamp(outputFolder, def, digests)
            }

            if (def.runtime === "tstt" && !def.chunkedManifestUrl) {
                await ensureTsttRuntime(tsttRuntimeDir, dlm)
            }

            return dlm.reportComplete()
        } catch (err) {
            if (dlm.isAbortError(err)) return { ok: false as const, error: "Download was cancelled." }
            return dlm.reportError(`Failed to download ${def.name}: ${dlm.errorMessage(err)}`)
        }
    }

    private static async downloadGitHubBinaryArchive(opts: {
        repoSlug: string
        exeName: string
        targetDir: string
        label: string
        dlm: DownloadManager
        fallbackEstimate: number
        extraModelBytes: number
        defTotalBytes: number
        selectAsset: (assets: Array<{ name: string; browser_download_url: string; size?: number }>) => { name: string; browser_download_url: string; size?: number } | undefined
    }): Promise<{ completedBytes: number; totalPackageBytes: number }> {
        const isWin = process.platform === "win32"
        const rootExe = path.join(opts.targetDir, opts.exeName)
        const hasExe = fs.existsSync(rootExe) && fs.statSync(rootExe).size > 4_096
        fs.mkdirSync(opts.targetDir, { recursive: true })

        let binaryTotalEstimate = 0
        let chosenAsset: { name: string; browser_download_url: string; size?: number } | null = null

        if (!hasExe) {
            const assets = await this.fetchGitHubBinaryAssets(opts.repoSlug)
            if (!assets.length) throw new Error(`No downloadable binary release archive found in ${opts.repoSlug}`)

            chosenAsset = opts.selectAsset(assets) || assets[0]
            binaryTotalEstimate = chosenAsset.size || opts.fallbackEstimate
        }

        const totalPackageBytes = binaryTotalEstimate + opts.extraModelBytes || opts.defTotalBytes
        let completedBytes = 0

        if (!hasExe && chosenAsset) {
            const archivePath = path.join(opts.targetDir, chosenAsset.name)
            await opts.dlm.downloadFile(chosenAsset.browser_download_url, archivePath, {
                totalBytes: binaryTotalEstimate,
                onProgress: (bytes) => {
                    sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                        url: opts.dlm.key,
                        name: `${opts.label} (Runtime)`,
                        progress: completedBytes + bytes,
                        total: totalPackageBytes,
                        status: "downloading"
                    })
                }
            })

            try {
                await execFileAsync("tar", ["-xf", archivePath, "-C", opts.targetDir])
            } catch {
                if (isWin && archivePath.endsWith(".zip")) {
                    await execFileAsync("powershell", [
                        "-NoProfile",
                        "-Command",
                        `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${opts.targetDir.replace(/'/g, "''")}' -Force`
                    ])
                } else {
                    throw new Error(`Could not extract ${chosenAsset.name}`)
                }
            } finally {
                opts.dlm.safeUnlink(archivePath)
            }

            if (!fs.existsSync(rootExe)) {
                const findExe = (dir: string): string | null => {
                    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                        const p = path.join(dir, entry.name)
                        if (entry.isDirectory()) {
                            const hit = findExe(p)
                            if (hit) return hit
                        } else if (entry.name.toLowerCase() === opts.exeName) {
                            return p
                        }
                    }
                    return null
                }
                const nestedExe = findExe(opts.targetDir)
                if (nestedExe) {
                    const nestedDir = path.dirname(nestedExe)
                    for (const item of fs.readdirSync(nestedDir)) {
                        const src = path.join(nestedDir, item)
                        const dst = path.join(opts.targetDir, item)
                        if (!fs.existsSync(dst)) fs.renameSync(src, dst)
                    }
                }
            }

            if (!fs.existsSync(rootExe)) {
                throw new Error(`Extracted ${chosenAsset.name}, but ${opts.exeName} was not found inside.`)
            }
            if (!isWin) {
                try {
                    fs.chmodSync(rootExe, 0o755)
                } catch {}
            }
            completedBytes += binaryTotalEstimate
        }

        return { completedBytes, totalPackageBytes }
    }

    private static async fetchGitHubBinaryAssets(repoSlug: string): Promise<Array<{ name: string; browser_download_url: string; size?: number }>> {
        const headers = { "User-Agent": "FreeShow-AI" }
        const escapedRepo = repoSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

        // Prefer GitHub Releases HTML + expanded_assets first (immune to unauthenticated api.github.com 60/hr IP 403 rate limits)
        try {
            const relRes = await net.fetch(`https://github.com/${repoSlug}/releases`, { headers })
            if (relRes.ok) {
                const html = await relRes.text()
                const tagMatches = Array.from(html.matchAll(new RegExp(`/${escapedRepo}/releases/tag/([^"/?#]+)`, "gi")))
                const tags = Array.from(new Set(tagMatches.map((m) => decodeURIComponent(m[1])))).slice(0, 6)

                for (const tag of tags) {
                    const expRes = await net.fetch(`https://github.com/${repoSlug}/releases/expanded_assets/${encodeURIComponent(tag)}`, { headers })
                    if (!expRes.ok) continue
                    const expHtml = await expRes.text()
                    const hrefMatches = Array.from(expHtml.matchAll(/href="([^"]*\/releases\/download\/[^"]+\.(?:zip|tar\.gz|tgz))"/gi))
                    const assets = hrefMatches
                        .map((m) => {
                            const relPath = m[1]
                            const name = decodeURIComponent(relPath.split("/").pop() || "")
                            return { name, browser_download_url: `https://github.com${relPath}` }
                        })
                        .filter((a) => a.name && !a.name.toLowerCase().includes("-lib-"))
                    if (assets.length) return assets
                }
            }
        } catch (err) {
            console.warn(`[GitHub] HTML release lookup failed for ${repoSlug}, falling back to API:`, (err as Error)?.message || err)
        }

        const apiRes = await net.fetch(`https://api.github.com/repos/${repoSlug}/releases?per_page=5`, {
            headers: { Accept: "application/vnd.github+json", ...headers }
        })
        if (!apiRes.ok) throw new Error(`GitHub Releases HTTP ${apiRes.status}`)

        const releases = (await apiRes.json()) as Array<{
            assets?: Array<{ name: string; browser_download_url: string; size?: number }>
        }>
        return releases
            .flatMap((r) => r.assets || [])
            .filter((a) => /\.(zip|tar\.gz|tgz)$/i.test(a.name) && !a.name.toLowerCase().includes("-lib-"))
    }

    private static async downloadBrainPackage(def: SttModelDefinition, outputFolder: string, brainRuntimeDir: string, dlm: DownloadManager, modeHint?: string) {
        const isWin = process.platform === "win32"
        const isMac = process.platform === "darwin"
        const exeName = isWin ? "llama-server.exe" : "llama-server"
        const modelEntry = def.files[0]
        if (!modelEntry?.url) throw new Error(`Missing GGUF URL for ${def.id}`)

        const modelPath = path.join(outputFolder, "model.gguf")
        const needModel = !fs.existsSync(modelPath) || fs.statSync(modelPath).size < 50_000_000
        const archToken = process.arch === "arm64" ? "arm64|aarch64" : "x64|x86_64|amd64"
        const wantVulkan = modeHint === "vulkan"

        const { completedBytes, totalPackageBytes } = await this.downloadGitHubBinaryArchive({
            repoSlug: "ggml-org/llama.cpp",
            exeName,
            targetDir: brainRuntimeDir,
            label: def.name,
            dlm,
            fallbackEstimate: 30_000_000,
            extraModelBytes: needModel ? def.totalBytes : 0,
            defTotalBytes: def.totalBytes,
            selectAsset: (assets) =>
                assets.find((a) => {
                    const n = a.name.toLowerCase()
                    if (/cudart|cuda|rocm|openvino|s390x|zdnn|sycl|hip|opencl/.test(n)) return false
                    if (isWin) return n.includes("win") && (wantVulkan ? n.includes("vulkan") : n.includes("cpu")) && new RegExp(archToken, "i").test(n)
                    if (isMac) return (n.includes("macos") || n.includes("darwin")) && new RegExp(archToken, "i").test(n)
                    return (n.includes("ubuntu") || n.includes("linux")) && !n.includes("vulkan") && new RegExp(archToken, "i").test(n)
                }) ||
                assets.find((a) => {
                    const n = a.name.toLowerCase()
                    if (/cudart|cuda|rocm|openvino|s390x|zdnn|sycl|hip|opencl/.test(n)) return false
                    if (isWin) return n.includes("win") && n.includes("cpu")
                    if (isMac) return n.includes("macos") || n.includes("darwin")
                    return n.includes("ubuntu") || n.includes("linux")
                })
        })

        if (needModel) {
            dlm.safeUnlink(modelPath)
            await dlm.downloadFile(modelEntry.url, modelPath, {
                totalBytes: def.totalBytes,
                onProgress: (bytes) => {
                    sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                        url: dlm.key,
                        name: `${def.name} (GGUF)`,
                        progress: completedBytes + bytes,
                        total: totalPackageBytes,
                        status: "downloading"
                    })
                }
            })

            const actualSize = fs.statSync(modelPath).size
            if (actualSize < 50_000_000) {
                dlm.safeUnlink(modelPath)
                throw new Error(`Brain GGUF download incomplete (${actualSize} bytes).`)
            }
        }

        await this.writeStamp(outputFolder, def, {})
    }

    private static async downloadChunkedTsttModel(def: SttModelDefinition, outputFolder: string, dlm: DownloadManager) {
        const res = await fetch(def.chunkedManifestUrl!)
        if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`)
        const manifest = (await res.json()) as {
            file: string
            bytes: number
            sha256: string
            chunks: { url: string; bytes: number; sha256: string }[]
        }

        const baseUrl = def.chunkedManifestUrl!.slice(0, def.chunkedManifestUrl!.lastIndexOf("/") + 1)
        const finalPath = path.join(outputFolder, def.chunkedOutputFile!)
        const expectedSha = (def.chunkedSha256 || manifest.sha256).toLowerCase()

        if (fs.existsSync(finalPath) && fs.statSync(finalPath).size === manifest.bytes) {
            const existing = await dlm.computeSha256(finalPath)
            if (existing === expectedSha) return
            dlm.safeUnlink(finalPath)
        }

        const partPaths: string[] = []
        let completedBytes = 0

        try {
            for (const chunk of manifest.chunks) {
                const partPath = path.join(outputFolder, chunk.url)
                partPaths.push(partPath)

                if (fs.existsSync(partPath) && fs.statSync(partPath).size === chunk.bytes) {
                    const ok = (await dlm.computeSha256(partPath)) === chunk.sha256.toLowerCase()
                    if (ok) {
                        completedBytes += chunk.bytes
                        continue
                    }
                    dlm.safeUnlink(partPath)
                }

                const base = completedBytes
                await dlm.downloadFile(`${baseUrl}${chunk.url}`, partPath, {
                    totalBytes: chunk.bytes,
                    onProgress: (bytes) => {
                        sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                            url: dlm.key,
                            name: dlm.name,
                            progress: base + bytes,
                            total: manifest.bytes || def.totalBytes,
                            status: "downloading"
                        })
                    }
                })

                const digest = await dlm.computeSha256(partPath)
                if (digest !== chunk.sha256.toLowerCase()) {
                    dlm.safeUnlink(partPath)
                    throw new Error(`Chunk ${chunk.url} failed checksum verification`)
                }
                completedBytes += chunk.bytes
            }

            // Concatenate chunks cleanly while verifying combined SHA-256
            const tmpCombined = `${finalPath}.tmp`
            dlm.safeUnlink(tmpCombined)
            const hash = crypto.createHash("sha256")
            const outStream = fs.createWriteStream(tmpCombined)
            const outDone = new Promise<void>((resolve, reject) => {
                outStream.once("error", reject)
                outStream.once("finish", resolve)
            })

            try {
                for (const p of partPaths) {
                    for await (const chunk of fs.createReadStream(p)) {
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                        hash.update(buf)
                        if (!outStream.write(buf)) {
                            await new Promise<void>((resDrain, rejDrain) => {
                                const onErr = (err: Error) => {
                                    outStream.off("drain", onDrain)
                                    rejDrain(err)
                                }
                                const onDrain = () => {
                                    outStream.off("error", onErr)
                                    resDrain()
                                }
                                outStream.once("drain", onDrain)
                                outStream.once("error", onErr)
                            })
                        }
                    }
                }
                outStream.end()
                await outDone
            } catch (e) {
                outStream.destroy()
                dlm.safeUnlink(tmpCombined)
                throw e
            }

            const finalDigest = hash.digest("hex")
            if (finalDigest !== expectedSha) {
                dlm.safeUnlink(tmpCombined)
                throw new Error(`Combined model ${def.chunkedOutputFile} failed SHA-256 verification`)
            }
            fs.renameSync(tmpCombined, finalPath)
            await this.writeStamp(outputFolder, def, { [def.chunkedOutputFile!]: finalDigest })
        } finally {
            for (const p of partPaths) dlm.safeUnlink(p)
        }
    }

    private static async downloadSherpaArchivePackage(def: SttModelDefinition, outputFolder: string, dlm: DownloadManager) {
        const archivePath = path.join(outputFolder, `${def.id}.tar.bz2`)
        await dlm.downloadFile(def.archiveUrl!, archivePath, {
            totalBytes: def.totalBytes,
            onProgress: (bytes, total) => {
                sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                    url: dlm.key,
                    name: def.name,
                    progress: bytes,
                    total: total || def.totalBytes,
                    status: "downloading"
                })
            }
        })

        try {
            await execFileAsync("tar", ["-xjf", archivePath, "-C", outputFolder])
        } finally {
            dlm.safeUnlink(archivePath)
        }

        // Flatten nested extracted directory so encoder/decoder/joiner/tokens sit at root of outputFolder
        const findTokens = (dir: string): string | null => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, entry.name)
                if (entry.isDirectory()) {
                    const hit = findTokens(p)
                    if (hit) return hit
                } else if (entry.name.toLowerCase() === "tokens.txt") {
                    return p
                }
            }
            return null
        }
        const rootTokens = path.join(outputFolder, "tokens.txt")
        if (!fs.existsSync(rootTokens)) {
            const nestedTokens = findTokens(outputFolder)
            if (nestedTokens) {
                const nestedDir = path.dirname(nestedTokens)
                for (const item of fs.readdirSync(nestedDir)) {
                    const src = path.join(nestedDir, item)
                    const dst = path.join(outputFolder, item)
                    if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true })
                    fs.renameSync(src, dst)
                }
                const topExtracted = path.relative(outputFolder, nestedDir).split(path.sep)[0]
                if (topExtracted && topExtracted !== "." && !topExtracted.startsWith("..")) {
                    const topPath = path.join(outputFolder, topExtracted)
                    if (fs.existsSync(topPath) && fs.statSync(topPath).isDirectory()) {
                        try {
                            fs.rmSync(topPath, { recursive: true, force: true })
                        } catch {}
                    }
                }
            }
        }
        await this.writeStamp(outputFolder, def, {})
    }

    private static async downloadEarshotModel(def: SttModelDefinition, outputFolder: string, dlm: DownloadManager, modeHint?: string) {
        const manifestUrl = `${def.earshotBaseUrl}/manifest.json`
        const res = await fetch(manifestUrl)
        if (!res.ok) throw new Error(`Earshot manifest HTTP ${res.status}`)
        const rawManifest = await res.text()
        const manifest = JSON.parse(rawManifest) as { files?: Record<string, { size?: number; sha256: string }> }
        const filesMap = manifest.files
        if (!filesMap) throw new Error("Invalid Earshot manifest.json")

        const wantFp32 = modeHint === "fp32" || modeHint === "wasm" || !filesMap["encoder-fp16.onnx"]
        const encBase = wantFp32 ? "encoder.onnx" : "encoder-fp16.onnx"
        const selected: string[] = []
        if (filesMap[encBase]) selected.push(encBase)
        if (filesMap[`${encBase}.data`]) selected.push(`${encBase}.data`)
        if (filesMap["decoder.bin"]) selected.push("decoder.bin")
        if (filesMap["decoder.json"]) selected.push("decoder.json")
        if (modeHint === "wasm" || !filesMap["decoder.bin"]) {
            if (filesMap["decoder.onnx"]) selected.push("decoder.onnx")
            if (filesMap["decoder.onnx.data"]) selected.push("decoder.onnx.data")
        }

        const totalBytes = selected.reduce((acc, f) => acc + Number(filesMap[f]?.size || 0), 0) || def.totalBytes
        let completedBytes = 0

        for (const f of selected) {
            const meta = filesMap[f]
            const target = path.join(outputFolder, f)
            if (fs.existsSync(target) && fs.statSync(target).size === (meta.size || fs.statSync(target).size)) {
                const existing = await dlm.computeSha256(target)
                if (existing === meta.sha256) {
                    completedBytes += fs.statSync(target).size
                    continue
                }
                dlm.safeUnlink(target)
            }

            const base = completedBytes
            await dlm.downloadFile(`${def.earshotBaseUrl}/${f}`, target, {
                onProgress: (bytes) => {
                    sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, {
                        url: dlm.key,
                        name: def.name,
                        progress: base + bytes,
                        total: totalBytes,
                        status: "downloading"
                    })
                }
            })

            const digest = await dlm.computeSha256(target)
            if (digest !== meta.sha256) {
                dlm.safeUnlink(target)
                throw new Error(`Earshot file ${f} failed SHA-256 verification`)
            }
            completedBytes += fs.statSync(target).size
        }

        fs.writeFileSync(path.join(outputFolder, "manifest.json"), rawManifest)
    }

    static cancelDownload(modelId: string) {
        this.getDownloadManager(modelId).cancel()
    }

    static async checkModelReady(modelId: string, modelDir: string, tsttRuntimeDir: string): Promise<"ok" | "missing" | "outdated"> {
        const def = STT_MODEL_REGISTRY[modelId]
        if (!def) return "missing"

        if (def.runtime === "earshot") {
            const earshotRuntimeDir = path.join(path.dirname(tsttRuntimeDir), "earshot-runtime")
            if (!isEarshotRuntimeReady(earshotRuntimeDir)) return "missing"
            try {
                const manifest = JSON.parse(fs.readFileSync(path.join(modelDir, "manifest.json"), "utf8")) as {
                    files?: Record<string, { size?: number; sha256: string }>
                }
                const fm = manifest.files || {}
                const hasFp16Enc =
                    fs.existsSync(path.join(modelDir, "encoder-fp16.onnx")) &&
                    (!fm["encoder-fp16.onnx.data"] || fs.statSync(path.join(modelDir, "encoder-fp16.onnx.data")).size === fm["encoder-fp16.onnx.data"].size)
                const hasFp32Enc =
                    fs.existsSync(path.join(modelDir, "encoder.onnx")) &&
                    (!fm["encoder.onnx.data"] || fs.statSync(path.join(modelDir, "encoder.onnx.data")).size === fm["encoder.onnx.data"].size)
                const hasGpuDec =
                    fs.existsSync(path.join(modelDir, "decoder.json")) &&
                    fs.existsSync(path.join(modelDir, "decoder.bin")) &&
                    (!fm["decoder.bin"] || fs.statSync(path.join(modelDir, "decoder.bin")).size === fm["decoder.bin"].size)
                const hasWasmDec =
                    fs.existsSync(path.join(modelDir, "decoder.onnx")) &&
                    (!fm["decoder.onnx.data"] || fs.statSync(path.join(modelDir, "decoder.onnx.data")).size === fm["decoder.onnx.data"].size)
                return (hasFp16Enc || hasFp32Enc) && (hasGpuDec || hasWasmDec) ? "ok" : "missing"
            } catch {
                return "missing"
            }
        }

        if (def.runtime === "brain") {
            const brainRuntimeDir = path.join(path.dirname(tsttRuntimeDir), "brain-runtime")
            const exeName = process.platform === "win32" ? "llama-server.exe" : "llama-server"
            const exePath = path.join(brainRuntimeDir, exeName)
            const exeOk = fs.existsSync(exePath) && fs.statSync(exePath).size > 4_096
            const ggufPath = path.join(modelDir, "model.gguf")
            const ggufOk = fs.existsSync(ggufPath) && fs.statSync(ggufPath).size >= 50_000_000
            return exeOk && ggufOk ? "ok" : "missing"
        }

        if (def.runtime === "sherpa") {
            if (def.archiveUrl) {
                if (!fs.existsSync(modelDir)) return "missing"
                const entries = fs
                    .readdirSync(modelDir)
                    .filter((f) => {
                        try {
                            return fs.statSync(path.join(modelDir, f)).size > 64
                        } catch {
                            return false
                        }
                    })
                    .map((f) => f.toLowerCase())
                const hasEnc = entries.some((n) => n.startsWith("encoder") && n.endsWith(".onnx"))
                const hasDec = entries.some((n) => n.startsWith("decoder") && n.endsWith(".onnx"))
                const hasJoiner = entries.some((n) => n.startsWith("joiner") && n.endsWith(".onnx"))
                const hasSingleOnnx = entries.some((n) => n.startsWith("model") && n.endsWith(".onnx"))
                const hasTokens = entries.includes("tokens.txt")
                return ((hasEnc && hasDec && hasJoiner) || hasSingleOnnx) && hasTokens ? "ok" : "missing"
            }
            if (this.isStampValid(modelDir, def)) return "ok"
            const allPresent = def.files.every((entry) => {
                const file = path.join(modelDir, entry.file)
                return fs.existsSync(file) && (!entry.size ? fs.statSync(file).size > 256 : fs.statSync(file).size === entry.size)
            })
            if (!allPresent) return "missing"
            await this.writeStamp(modelDir, def, {})
            return "ok"
        }

        if (def.runtime === "tinyasr") {
            const isSpark = def.id === "tinyasr-spark-en"
            const hasModel = isSpark
                ? (fs.existsSync(path.join(modelDir, "spark-en.tzf")) && fs.statSync(path.join(modelDir, "spark-en.tzf")).size > 1_000_000) ||
                  (fs.existsSync(path.join(modelDir, "spark-en.tzf.bin")) && fs.statSync(path.join(modelDir, "spark-en.tzf.bin")).size > 1_000_000)
                : (fs.existsSync(path.join(modelDir, "en-ru-uk.tzf.gz")) && fs.statSync(path.join(modelDir, "en-ru-uk.tzf.gz")).size > 1_000_000) ||
                  (fs.existsSync(path.join(modelDir, "en-ru-uk.tzf")) && fs.statSync(path.join(modelDir, "en-ru-uk.tzf")).size > 1_000_000)
            const sharedVad = path.join(path.dirname(modelDir), "tinyasr-en", "silero_vad.onnx")
            const hasVad =
                (fs.existsSync(path.join(modelDir, "silero_vad.onnx.gz")) && fs.statSync(path.join(modelDir, "silero_vad.onnx.gz")).size > 100_000) ||
                (fs.existsSync(path.join(modelDir, "silero_vad.onnx")) && fs.statSync(path.join(modelDir, "silero_vad.onnx")).size > 100_000) ||
                (fs.existsSync(sharedVad) && fs.statSync(sharedVad).size > 100_000)
            return hasModel && hasVad ? "ok" : "missing"
        }

        if (def.runtime === "addon") {
            return def.files.every((entry) => {
                const file = path.join(modelDir, entry.file)
                return fs.existsSync(file) && fs.statSync(file).size > 256
            })
                ? "ok"
                : "missing"
        }

        if (!isTsttRuntimeReady(tsttRuntimeDir)) {
            try {
                await ensureTsttRuntime(tsttRuntimeDir)
            } catch {
                return "missing"
            }
        }
        if (def.chunkedOutputFile && def.chunkedSha256) {
            const filePath = path.join(modelDir, def.chunkedOutputFile)
            if (!fs.existsSync(filePath)) return "missing"
            if (this.isChunkedStampValid(modelDir, def)) return "ok"
            const digest = await this.getDownloadManager(modelId).computeSha256(filePath)
            if (digest !== def.chunkedSha256) return "outdated"
            await this.writeStamp(modelDir, def, { [def.chunkedOutputFile]: digest })
            return "ok"
        }

        if (this.isStampValid(modelDir, def)) return "ok"

        const dlm = this.getDownloadManager(modelId)
        const digests: Record<string, string> = {}
        let outdated = false

        for (const entry of def.files) {
            const file = path.join(modelDir, entry.file)
            if (!fs.existsSync(file)) return "missing"
            const digest = await dlm.computeSha256(file)
            if (digest !== entry.sha256) outdated = true
            digests[entry.file] = digest
        }

        if (outdated) return "outdated"
        await this.writeStamp(modelDir, def, digests)
        return "ok"
    }

    private static async writeStamp(modelDir: string, def: SttModelDefinition, digests: Record<string, string>) {
        const files: Record<string, { sha256: string; size: number; mtimeMs: number }> = {}
        const list = def.chunkedOutputFile
            ? [{ file: def.chunkedOutputFile, sha256: def.chunkedSha256 || "" }]
            : def.files
        for (const entry of list) {
            const p = path.join(modelDir, entry.file)
            if (!fs.existsSync(p)) continue
            const stats = fs.statSync(p)
            files[entry.file] = { sha256: digests[entry.file] || entry.sha256, size: stats.size, mtimeMs: stats.mtimeMs }
        }
        try {
            fs.writeFileSync(path.join(modelDir, "model.json"), JSON.stringify({ revision: def.revision, files }, null, 4))
        } catch (err) {
            console.error(`[${def.id}] Could not write model.json:`, err)
        }
    }

    private static isChunkedStampValid(modelDir: string, def: SttModelDefinition): boolean {
        try {
            const stamp = JSON.parse(fs.readFileSync(path.join(modelDir, "model.json"), "utf8"))
            const f = def.chunkedOutputFile!
            const stamped = stamp.files?.[f]
            if (stamp.revision !== def.revision || !stamped || stamped.sha256 !== def.chunkedSha256) return false
            const stats = fs.statSync(path.join(modelDir, f))
            return stats.size === stamped.size && stats.mtimeMs === stamped.mtimeMs
        } catch {
            return false
        }
    }

    private static isStampValid(modelDir: string, def: SttModelDefinition): boolean {
        try {
            const stamp = JSON.parse(fs.readFileSync(path.join(modelDir, "model.json"), "utf8"))
            if (stamp.revision !== def.revision || !stamp.files) return false
            return def.files.every((entry) => {
                const stamped = stamp.files[entry.file]
                if (!stamped || stamped.sha256 !== entry.sha256) return false
                const stats = fs.statSync(path.join(modelDir, entry.file))
                return stats.size === stamped.size && stats.mtimeMs === stamped.mtimeMs
            })
        } catch {
            return false
        }
    }
}

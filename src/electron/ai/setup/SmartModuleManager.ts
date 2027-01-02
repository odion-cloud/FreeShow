import { app, net } from "electron"
import { execFile, spawn, type ChildProcess } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"
import { DownloadManager } from "./DownloadManager"
import { LocalModelManager } from "./LocalModelManager"
import { STT_MODEL_REGISTRY } from "./models/sttModelRegistry"

function dirSizeBytes(dir: string): number {
    try {
        let total = 0
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name)
            if (entry.isDirectory()) total += dirSizeBytes(p)
            else if (entry.isFile()) total += fs.statSync(p).size
        }
        return total
    } catch {
        return 0
    }
}

const execFileAsync = promisify(execFile)

export const SMART_MODULE_ID = "freeshow-smart"
export const SMART_MODULE_REPO = "odion-cloud/freeshow-smart"
export const SMART_MODULE_ASSET = "freeshow-smart-win-x64.zip"
export const SMART_MODULE_DOWNLOAD_KEY = "freeshow-smart-module"
export const SMART_MODULE_PORT = 5520

export interface DetectedModelSummary {
    id: string
    name: string
    runtime: string
    ready: boolean
    sizeBytes: number
    localPath?: string
}

export interface SmartModuleStatus {
    installed: boolean
    running: boolean
    version: string
    moduleDir: string
    binaryPath: string
    url: string
    platformSupported: boolean
    detectedModels: DetectedModelSummary[]
    readyModelCount: number
    totalModelCount: number
    rssMb?: number
    lastError?: string
}

export interface SmartModuleUpdateCheck {
    ok: boolean
    installedVersion: string
    latestVersion: string
    updateAvailable: boolean
    downloadUrl: string
    assetSize?: number
    releaseNotes?: string
    error?: string
}

interface ModuleManifest {
    id?: string
    name?: string
    version?: string
    repo?: string
    releaseAsset?: string
    binary?: string
    port?: number
}

function compareSemver(a: string, b: string): number {
    const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0)
    const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0)
    const len = Math.max(pa.length, pb.length, 3)
    for (let i = 0; i < len; i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0)
        if (diff !== 0) return diff > 0 ? 1 : -1
    }
    return 0
}

function getBinaryName(): string {
    return process.platform === "win32" ? "freeshow-smart.exe" : "freeshow-smart"
}

export class SmartModuleManager {
    private static proc: ChildProcess | null = null
    private static downloadManager: DownloadManager | null = null
    private static lastError = ""

    static getModuleDir(): string {
        return path.join(app.getPath("userData"), "modules", SMART_MODULE_ID)
    }

    static getBinaryPath(): string {
        return path.join(this.getModuleDir(), getBinaryName())
    }

    static getManifestPath(): string {
        return path.join(this.getModuleDir(), "module.json")
    }

    static isInstalled(): boolean {
        try {
            const exe = this.getBinaryPath()
            return fs.existsSync(exe) && fs.statSync(exe).size > 100_000
        } catch {
            return false
        }
    }

    static readManifest(): ModuleManifest | null {
        try {
            const p = this.getManifestPath()
            if (!fs.existsSync(p)) return null
            return JSON.parse(fs.readFileSync(p, "utf8")) as ModuleManifest
        } catch {
            return null
        }
    }

    static async scanExistingModels(): Promise<DetectedModelSummary[]> {
        const entries = Object.values(STT_MODEL_REGISTRY)
        const results: DetectedModelSummary[] = []
        for (const def of entries) {
            try {
                const st = await LocalModelManager.getStatus(def.id)
                const ready = Boolean(st.ready)
                let sizeBytes = 0
                if (ready && st.localPath && fs.existsSync(st.localPath)) {
                    try {
                        sizeBytes = def.runtime === "addon" && def.files.length === 1
                            ? fs.statSync(path.join(st.localPath, def.files[0].file)).size
                            : dirSizeBytes(st.localPath)
                    } catch {
                        sizeBytes = def.totalBytes || 0
                    }
                }
                results.push({
                    id: def.id,
                    name: def.name,
                    runtime: def.runtime,
                    ready,
                    sizeBytes,
                    localPath: st.localPath ?? undefined
                })
            } catch {
                results.push({
                    id: def.id,
                    name: def.name,
                    runtime: def.runtime,
                    ready: false,
                    sizeBytes: 0
                })
            }
        }
        return results
    }

    private static async probeHealth(): Promise<{ ok: boolean; version?: string; rssMb?: number }> {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 800)
        try {
            const res = await fetch(`http://127.0.0.1:${SMART_MODULE_PORT}/health`, { signal: controller.signal })
            if (!res.ok) return { ok: false }
            const data = (await res.json()) as { ok?: boolean; version?: string; rss_mb?: number }
            return { ok: Boolean(data.ok), version: data.version, rssMb: data.rss_mb }
        } catch {
            return { ok: false }
        } finally {
            clearTimeout(timer)
        }
    }

    static async getStatus(): Promise<SmartModuleStatus> {
        const moduleDir = this.getModuleDir()
        const binaryPath = this.getBinaryPath()
        const manifest = this.readManifest()
        const installed = fs.existsSync(binaryPath) && fs.statSync(binaryPath).size > 100_000
        const health = await this.probeHealth()
        const detectedModels = await this.scanExistingModels()
        const readyModelCount = detectedModels.filter((m) => m.ready).length

        return {
            installed,
            running: health.ok,
            version: manifest?.version || health.version || (installed ? "1.0.0" : ""),
            moduleDir,
            binaryPath,
            url: `http://127.0.0.1:${SMART_MODULE_PORT}`,
            platformSupported: process.platform === "win32",
            detectedModels,
            readyModelCount,
            totalModelCount: detectedModels.length,
            rssMb: health.rssMb,
            lastError: this.lastError || undefined
        }
    }

    static async checkForUpdate(): Promise<SmartModuleUpdateCheck> {
        const manifest = this.readManifest()
        const installedVersion = manifest?.version || ""
        const fallbackUrl = `https://github.com/${SMART_MODULE_REPO}/releases/latest/download/${SMART_MODULE_ASSET}`

        try {
            const res = await net.fetch(`https://api.github.com/repos/${SMART_MODULE_REPO}/releases/latest`, {
                headers: { Accept: "application/vnd.github+json", "User-Agent": "FreeShow-Smart-Updater" }
            })
            if (res.ok) {
                const json = (await res.json()) as {
                    tag_name?: string
                    body?: string
                    assets?: Array<{ name: string; browser_download_url: string; size?: number }>
                }
                const latestVersion = String(json.tag_name || "").replace(/^v/i, "") || "1.0.0"
                const asset = json.assets?.find((a) => a.name.toLowerCase() === SMART_MODULE_ASSET.toLowerCase()) || json.assets?.find((a) => a.name.endsWith(".zip"))
                const updateAvailable = !installedVersion || compareSemver(latestVersion, installedVersion) > 0
                return {
                    ok: true,
                    installedVersion,
                    latestVersion,
                    updateAvailable,
                    downloadUrl: asset?.browser_download_url || fallbackUrl,
                    assetSize: asset?.size,
                    releaseNotes: String(json.body || "").slice(0, 500)
                }
            }

            // Fallback when GitHub API is rate-limited: inspect redirect target of /releases/latest
            const htmlRes = await net.fetch(`https://github.com/${SMART_MODULE_REPO}/releases/latest`, {
                method: "HEAD",
                headers: { "User-Agent": "FreeShow-Smart-Updater" }
            })
            const match = htmlRes.url.match(/\/releases\/tag\/([^/?#]+)/i)
            if (match) {
                const latestVersion = decodeURIComponent(match[1]).replace(/^v/i, "")
                return {
                    ok: true,
                    installedVersion,
                    latestVersion,
                    updateAvailable: !installedVersion || compareSemver(latestVersion, installedVersion) > 0,
                    downloadUrl: fallbackUrl
                }
            }
            return { ok: false, installedVersion, latestVersion: "", updateAvailable: false, downloadUrl: fallbackUrl, error: `GitHub returned HTTP ${res.status}` }
        } catch (err) {
            return {
                ok: false,
                installedVersion,
                latestVersion: "",
                updateAvailable: false,
                downloadUrl: fallbackUrl,
                error: String((err as Error)?.message || err)
            }
        }
    }

    static async installOrUpdate(): Promise<{ ok: boolean; status?: SmartModuleStatus; error?: string }> {
        this.lastError = ""
        if (process.platform !== "win32") {
            const error = "Prebuilt FreeShow Smart zip currently targets Windows x64."
            this.lastError = error
            return { ok: false, error }
        }

        await this.stop()

        const dlm = new DownloadManager(SMART_MODULE_DOWNLOAD_KEY, "FreeShow Smart Module")
        this.downloadManager = dlm
        const update = await this.checkForUpdate()
        const downloadUrl = update.downloadUrl || `https://github.com/${SMART_MODULE_REPO}/releases/latest/download/${SMART_MODULE_ASSET}`

        const tmpRoot = path.join(os.tmpdir(), `freeshow-smart-install-${Date.now()}`)
        const zipPath = path.join(tmpRoot, SMART_MODULE_ASSET)
        const stageDir = path.join(tmpRoot, "extract")

        try {
            fs.mkdirSync(stageDir, { recursive: true })
            await dlm.downloadFile(downloadUrl, zipPath, { totalBytes: update.assetSize })

            await execFileAsync("powershell", [
                "-NoProfile",
                "-Command",
                `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`
            ])

            const exeInStage = path.join(stageDir, getBinaryName())
            if (!fs.existsSync(exeInStage)) {
                throw new Error("Downloaded archive did not contain freeshow-smart.exe")
            }

            const targetDir = this.getModuleDir()
            fs.mkdirSync(path.dirname(targetDir), { recursive: true })
            if (fs.existsSync(targetDir)) {
                fs.rmSync(targetDir, { recursive: true, force: true })
            }
            fs.mkdirSync(targetDir, { recursive: true })

            // Copy extracted files into module dir (preserves %APPDATA%/freeshow/bin/ & ai-smart-rust.json!)
            fs.cpSync(stageDir, targetDir, { recursive: true, force: true })

            // If running in a writable FreeShow dev workspace, place packaged Svelte components into their project paths
            try {
                const manifestPath = path.join(targetDir, "svelte", "manifest.json")
                const workspaceRoot = process.cwd()
                if (fs.existsSync(manifestPath) && fs.existsSync(path.join(workspaceRoot, "src", "frontend"))) {
                    const sm = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { files?: Array<{ source: string; target: string }> }
                    for (const item of sm.files || []) {
                        const src = path.join(targetDir, item.source)
                        const dst = path.join(workspaceRoot, item.target)
                        if (fs.existsSync(src)) {
                            fs.mkdirSync(path.dirname(dst), { recursive: true })
                            fs.copyFileSync(src, dst)
                        }
                    }
                }
            } catch {}

            dlm.reportComplete()

            // Automatically start the headless Rust server immediately after install
            await this.start()
            const status = await this.getStatus()
            return { ok: true, status }
        } catch (err) {
            const msg = String((err as Error)?.message || err)
            this.lastError = msg
            dlm.reportError(`FreeShow Smart install failed: ${msg}`)
            return { ok: false, error: msg }
        } finally {
            this.downloadManager = null
            try {
                fs.rmSync(tmpRoot, { recursive: true, force: true })
            } catch {}
        }
    }

    static cancelInstall() {
        this.downloadManager?.cancel()
    }

    static async start(includeStatus = false): Promise<{ ok: boolean; status?: SmartModuleStatus; error?: string }> {
        this.lastError = ""
        const already = await this.probeHealth()
        if (already.ok) {
            return includeStatus ? { ok: true, status: await this.getStatus() } : { ok: true }
        }

        const exe = this.getBinaryPath()
        if (!fs.existsSync(exe)) {
            return { ok: false, error: "FreeShow Smart module is not installed yet." }
        }

        const env: NodeJS.ProcessEnv = { ...process.env }
        const bundledOrt = path.join(this.getModuleDir(), "onnxruntime.dll")
        const bundledSherpa = path.join(this.getModuleDir(), "sherpa-onnx-c-api.dll")
        if (fs.existsSync(bundledOrt)) {
            env.ORT_DYLIB_PATH = bundledOrt
        }
        if (fs.existsSync(bundledSherpa)) {
            env.SHERPA_ONNX_DLL = bundledSherpa
        }

        try {
            const child = spawn(exe, [], {
                cwd: this.getModuleDir(),
                env,
                windowsHide: true,
                detached: false,
                stdio: "ignore"
            })
            this.proc = child
            child.once("exit", () => {
                if (this.proc === child) this.proc = null
            })
            child.once("error", (err) => {
                this.lastError = err.message
                if (this.proc === child) this.proc = null
            })

            const deadline = Date.now() + 8000
            while (Date.now() < deadline) {
                const h = await this.probeHealth()
                if (h.ok) return includeStatus ? { ok: true, status: await this.getStatus() } : { ok: true }
                await new Promise((r) => setTimeout(r, 200))
            }
            return { ok: false, error: "FreeShow Smart started but did not respond on port 5520." }
        } catch (err) {
            const msg = String((err as Error)?.message || err)
            this.lastError = msg
            return { ok: false, error: msg }
        }
    }

    static async stop(): Promise<{ ok: boolean }> {
        const active = this.proc
        this.proc = null
        if (active && !active.killed) {
            try {
                active.kill()
            } catch {}
        }
        if (process.platform === "win32") {
            try {
                await execFileAsync("taskkill", ["/IM", "freeshow-smart.exe", "/F"])
            } catch {}
        }
        return { ok: true }
    }

    static async openUi(): Promise<{ ok: boolean; url: string }> {
        const url = `http://127.0.0.1:${SMART_MODULE_PORT}`
        return { ok: true, url }
    }

    static async uninstall(deleteModels = false): Promise<{ ok: boolean; status?: SmartModuleStatus; error?: string }> {
        try {
            await this.stop()
            const targetDir = this.getModuleDir()
            if (fs.existsSync(targetDir)) {
                fs.rmSync(targetDir, { recursive: true, force: true })
            }
            if (deleteModels) {
                const binDir = path.join(app.getPath("userData"), "bin")
                for (const sub of ["stt-models", "voice-isolation"]) {
                    const p = path.join(binDir, sub)
                    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true })
                }
            }
            return { ok: true, status: await this.getStatus() }
        } catch (err) {
            return { ok: false, error: String((err as Error)?.message || err) }
        }
    }
}


import crypto from "crypto"
import { net } from "electron"
import fs from "fs"
import path from "path"
import { Readable } from "stream"
import { pipeline } from "stream/promises"
import { ToMain } from "../../../types/IPC/ToMain"
import { sendToMain } from "../../IPC/main"

export interface AiDownloadOptions {
    totalBytes?: number
    onProgress?: (downloaded: number, total: number) => void
}

const PROGRESS_INTERVAL = 200
const MAX_ATTEMPTS = 5
const STALL_TIMEOUT_MS = 25_000

export class DownloadManager {
    key: string
    name: string

    private activeDownload: { controller: AbortController; partPath: string } | null = null

    constructor(key: string, name?: string) {
        this.key = key
        this.name = name || key.toUpperCase()
    }

    isDownloading = () => this.activeDownload !== null

    cancel(): void {
        if (!this.activeDownload) return

        const { controller, partPath } = this.activeDownload
        this.activeDownload = null

        controller.abort()
        this.safeUnlink(partPath)
        this.sendProgress(0, 0, "error")
    }

    reportError(errorSentence: string) {
        this.sendProgress(0, 0, "error")
        sendToMain(ToMain.TOAST, errorSentence)
        return { ok: false as const, error: errorSentence }
    }

    reportComplete() {
        this.sendProgress(1, 1, "complete")
        return { ok: true as const }
    }

    async downloadFile(url: string, destPath: string, options: AiDownloadOptions = {}): Promise<void> {
        const partPath = `${destPath}.part`
        const controller = new AbortController()
        this.activeDownload = { controller, partPath }

        await fs.promises.mkdir(path.dirname(destPath), { recursive: true })
        if (controller.signal.aborted) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" })

        let totalBytes = options.totalBytes || 0

        try {
            for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                if (attempt > 1) {
                    await new Promise<void>((resolve, reject) => {
                        if (controller.signal.aborted) {
                            reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }))
                            return
                        }
                        const timer = setTimeout(() => {
                            controller.signal.removeEventListener("abort", onAbort)
                            resolve()
                        }, Math.min(4000, 1200 * (attempt - 1)))
                        const onAbort = () => {
                            clearTimeout(timer)
                            reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }))
                        }
                        controller.signal.addEventListener("abort", onAbort, { once: true })
                    })
                }

                let resumeAt = attempt > 1 && fs.existsSync(partPath) ? (await fs.promises.stat(partPath)).size : 0
                if (options.totalBytes && resumeAt >= options.totalBytes) {
                    this.safeUnlink(partPath)
                    resumeAt = 0
                }

                const attemptController = new AbortController()
                const onParentAbort = () => attemptController.abort()
                if (controller.signal.aborted) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" })
                controller.signal.addEventListener("abort", onParentAbort, { once: true })

                let stalled = false
                let stallTimer: NodeJS.Timeout | null = null
                const resetStallTimer = () => {
                    if (stallTimer) clearTimeout(stallTimer)
                    stallTimer = setTimeout(() => {
                        stalled = true
                        attemptController.abort()
                    }, STALL_TIMEOUT_MS)
                }

                try {
                    resetStallTimer()
                    const response = await net.fetch(url, {
                        signal: attemptController.signal,
                        headers: resumeAt > 0 ? { Range: `bytes=${resumeAt}-` } : {}
                    })

                    if (response.status === 416 && resumeAt > 0) {
                        this.safeUnlink(partPath)
                        if (attempt >= MAX_ATTEMPTS) throw new Error(`Download failed (416): ${url}`)
                        continue
                    }

                    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${url}`)

                    const contentEncoding = (response.headers.get("content-encoding") || "").trim().toLowerCase()
                    const isEncoded = Boolean(contentEncoding && contentEncoding !== "identity")
                    const resumed = !isEncoded && resumeAt > 0 && response.status === 206
                    const headerLength = Number(response.headers.get("content-length")) || 0
                    const remainingBytes = isEncoded ? 0 : headerLength
                    const expectedTotal = options.totalBytes || (resumed ? (remainingBytes ? resumeAt + remainingBytes : 0) : remainingBytes)
                    if (!totalBytes || !resumed) totalBytes = expectedTotal

                    let downloadedBytes = resumed ? resumeAt : 0
                    let lastProgressAt = 0

                    if (options.onProgress) {
                        options.onProgress(downloadedBytes, totalBytes)
                    } else {
                        this.sendProgress(downloadedBytes, totalBytes, "downloading")
                    }

                    resetStallTimer()
                    const body = Readable.fromWeb(response.body as any)
                    body.on("data", (chunk: Buffer) => {
                        resetStallTimer()
                        downloadedBytes += chunk.length
                        const now = Date.now()
                        if (now - lastProgressAt >= PROGRESS_INTERVAL || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
                            lastProgressAt = now
                            if (options.onProgress) {
                                options.onProgress(downloadedBytes, totalBytes)
                            } else {
                                this.sendProgress(downloadedBytes, totalBytes, "downloading")
                            }
                        }
                    })

                    await pipeline(body, fs.createWriteStream(partPath, { flags: resumed ? "a" : "w" }))
                    if (!isEncoded && remainingBytes > 0 && downloadedBytes < (resumed ? resumeAt + remainingBytes : remainingBytes)) {
                        throw new Error(`Download incomplete: got ${downloadedBytes} bytes`)
                    }

                    await fs.promises.rename(partPath, destPath)
                    return
                } catch (err) {
                    if (controller.signal.aborted) throw err
                    if (!stalled && this.isAbortError(err)) throw err
                    if (attempt >= MAX_ATTEMPTS) {
                        throw stalled ? new Error(`Download stalled after ${STALL_TIMEOUT_MS / 1000}s without data: ${url}`) : err
                    }
                    continue
                } finally {
                    if (stallTimer) clearTimeout(stallTimer)
                    controller.signal.removeEventListener("abort", onParentAbort)
                }
            }
        } finally {
            this.safeUnlink(partPath)
            if (this.activeDownload?.controller === controller) this.activeDownload = null
        }
    }

    async computeSha256(filePath: string): Promise<string> {
        const hash = crypto.createHash("sha256")
        await pipeline(fs.createReadStream(filePath), hash)
        return hash.digest("hex")
    }

    isAbortError = (err: unknown) => (err as Error)?.name === "AbortError" || (err as { code?: string })?.code === "ABORT_ERR"
    errorMessage = (err: unknown) => (err as Error)?.message || String(err)

    private sendProgress(progress: number, total: number, status: "downloading" | "complete" | "error"): void {
        sendToMain(ToMain.MEDIA_DOWNLOAD_PROGRESS, { url: this.key, name: this.name, progress, total, status })
    }

    safeUnlink(filePath: string): void {
        try {
            fs.unlinkSync(filePath)
        } catch {}
    }
}

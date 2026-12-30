import { spawn, type ChildProcess } from "child_process"
import { app } from "electron"
import fs from "fs"
import http from "http"
import net from "net"
import os from "os"
import path from "path"
import type { LLMCompletionOptions } from "../../../../types/ai/Ai"
import { STT_MODEL_REGISTRY } from "../../setup/models/sttModelRegistry"
import type { ModelOption } from "./APIProvider"

export const DEFAULT_BRAIN_MODEL_ID = "brain-lfm25-350m"
const IDLE_SHUTDOWN_MS = 10 * 60 * 1000
const STARTUP_TIMEOUT_MS = 20000
const RUST_SMART_PORT = 5520

async function tryRustBrainComplete(modelId: string, options: LLMCompletionOptions): Promise<string | null> {
    return new Promise((resolve) => {
        const payload = JSON.stringify({
            model: modelId,
            systemPrompt: options.systemPrompt,
            prompt: options.prompt,
            jsonSchema: options.jsonSchema,
            temperature: options.temperature ?? 0.15,
            maxTokens: options.maxTokens ?? 1024
        })
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: RUST_SMART_PORT,
                path: "/brain/complete",
                method: "POST",
                timeout: 90000,
                headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            },
            (res) => {
                const chunks: Buffer[] = []
                res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
                res.on("end", () => {
                    if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) {
                        try {
                            const data = JSON.parse(Buffer.concat(chunks).toString("utf8"))
                            if (data?.ok && typeof data.text === "string" && data.text.trim()) {
                                resolve(stripThinkTags(data.text))
                                return
                            }
                        } catch {}
                    }
                    resolve(null)
                })
            }
        )
        req.on("timeout", () => {
            req.destroy()
            resolve(null)
        })
        req.on("error", () => resolve(null))
        req.write(payload)
        req.end()
    })
}

function getBinDir(): string {
    const userData = typeof app?.getPath === "function" ? app.getPath("userData") : os.tmpdir()
    return path.join(userData, "bin")
}

export function getLocalLlamaRuntimeDir(): string {
    return path.join(getBinDir(), "brain-runtime")
}

export function getBrainModelDir(modelId: string): string {
    return path.join(getBinDir(), "stt-models", modelId)
}

export function getBrainExecutablePath(runtimeDir: string = getLocalLlamaRuntimeDir()): string | null {
    const exeName = process.platform === "win32" ? "llama-server.exe" : "llama-server"
    const exePath = path.join(runtimeDir, exeName)
    try {
        if (fs.existsSync(exePath) && fs.statSync(exePath).size > 4_096) return exePath
    } catch {}
    return null
}

export function isBrainPackageReady(modelId: string, modelDir: string = getBrainModelDir(modelId), runtimeDir: string = getLocalLlamaRuntimeDir()): boolean {
    if (!getBrainExecutablePath(runtimeDir)) return false
    const ggufPath = path.join(modelDir, "model.gguf")
    try {
        return fs.existsSync(ggufPath) && fs.statSync(ggufPath).size >= 50_000_000
    } catch {
        return false
    }
}

export function listDownloadedBrainModels(): ModelOption[] {
    const models: ModelOption[] = []
    for (const def of Object.values(STT_MODEL_REGISTRY)) {
        if (def.runtime !== "brain") continue
        if (isBrainPackageReady(def.id)) {
            models.push({ id: def.id, name: def.name })
        }
    }
    return models
}

export function isQwen3ModelId(modelId: string): boolean {
    return /qwen3/i.test(modelId || "")
}

export function stripThinkTags(text: string): string {
    if (!text) return ""
    return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim()
}

function buildLocalMessages(options: LLMCompletionOptions): any[] {
    const messages: any[] = []
    if (options.systemPrompt) messages.push({ role: "system", content: options.systemPrompt })
    messages.push({ role: "user", content: options.prompt })
    return messages
}

function localHttpRequest(
    port: number,
    reqPath: string,
    opts: { method?: "GET" | "POST"; body?: any; timeout?: number; signal?: AbortSignal } = {}
): Promise<{ status: number; data: any }> {
    return new Promise((resolve, reject) => {
        const payload = opts.body ? JSON.stringify(opts.body) : ""
        const req = http.request(
            {
                hostname: "127.0.0.1",
                port,
                path: reqPath,
                method: opts.method || "GET",
                timeout: opts.timeout ?? 15000,
                headers: payload
                    ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
                    : undefined
            },
            (res) => {
                const chunks: Buffer[] = []
                res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
                res.on("end", () => {
                    const raw = Buffer.concat(chunks).toString("utf8")
                    let data: any = raw
                    try {
                        data = raw ? JSON.parse(raw) : {}
                    } catch {}
                    const status = res.statusCode || 0
                    if (status >= 200 && status < 300) {
                        resolve({ status, data })
                    } else {
                        const msg = typeof data?.error === "string" ? data.error : data?.error?.message || `HTTP ${status}`
                        reject(new Error(msg))
                    }
                })
            }
        )

        const onAbort = () => {
            req.destroy(new Error("Request aborted"))
        }
        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbort()
                return
            }
            opts.signal.addEventListener("abort", onAbort, { once: true })
        }

        req.on("timeout", () => req.destroy(new Error("Request timed out")))
        req.on("error", (err) => {
            opts.signal?.removeEventListener("abort", onAbort)
            reject(err)
        })
        req.on("close", () => {
            opts.signal?.removeEventListener("abort", onAbort)
        })

        if (payload) req.write(payload)
        req.end()
    })
}

export function buildLocalLlamaCompletionBody(modelId: string, options: LLMCompletionOptions): Record<string, any> {
    const resolvedModel = modelId || DEFAULT_BRAIN_MODEL_ID
    const body: Record<string, any> = {
        model: resolvedModel,
        temperature: options.temperature ?? 0.15,
        top_p: 0.9,
        repeat_penalty: 1.08,
        repeat_last_n: 64,
        max_tokens: options.maxTokens ?? 1024,
        messages: buildLocalMessages(options)
    }

    if (options.jsonSchema) {
        body.response_format = {
            type: "json_schema",
            json_schema: {
                name: "response_schema",
                strict: true,
                schema: options.jsonSchema
            }
        }
    }

    // Qwen3 emits chain-of-thought <think> tokens unless explicitly disabled
    if (isQwen3ModelId(resolvedModel)) {
        body.chat_template_kwargs = { enable_thinking: false }
    }

    return body
}

async function allocateFreePort(): Promise<number> {
    return new Promise((resolve) => {
        const srv = net.createServer()
        srv.unref()
        srv.once("error", () => resolve(18895))
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address()
            const port = typeof addr === "object" && addr ? addr.port : 18895
            srv.close(() => resolve(port))
        })
    })
}

async function waitForHealth(port: number, proc: ChildProcess, getStderr: () => string, timeoutMs = STARTUP_TIMEOUT_MS): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (proc.exitCode !== null) {
            throw new Error(`llama-server exited early (code ${proc.exitCode})${getStderr() ? `: ${getStderr()}` : ""}`)
        }
        try {
            const { status } = await localHttpRequest(port, "/health", { timeout: 1500 })
            if (status >= 200 && status < 300) return
        } catch {}
        await new Promise((r) => setTimeout(r, 150))
    }
    throw new Error(`Timed out waiting for local llama-server to become ready${getStderr() ? `: ${getStderr()}` : ""}`)
}

class LocalLlamaRuntime {
    private proc: ChildProcess | null = null
    private port = 0
    private modelId = ""
    private modelPath = ""
    private idleTimer: ReturnType<typeof setTimeout> | null = null
    private startLock: Promise<number> | null = null

    private touchIdleTimer() {
        if (this.idleTimer) clearTimeout(this.idleTimer)
        this.idleTimer = setTimeout(() => {
            this.stop()
        }, IDLE_SHUTDOWN_MS)
        if (typeof this.idleTimer.unref === "function") this.idleTimer.unref()
    }

    private resolveModelTarget(requestedModelId?: string): { modelId: string; exePath: string; modelPath: string } {
        const exePath = getBrainExecutablePath()
        if (!exePath) {
            throw new Error("Local Tiny Brain runtime is not installed yet. Download a Brain model in Settings -> Smart -> Models.")
        }

        const candidateIds = [requestedModelId, DEFAULT_BRAIN_MODEL_ID, "brain-qwen3-06b", "brain-qwen25-05b", ...Object.values(STT_MODEL_REGISTRY).filter((d) => d.runtime === "brain").map((d) => d.id)].filter(Boolean) as string[]
        for (const id of candidateIds) {
            const ggufPath = path.join(getBrainModelDir(id), "model.gguf")
            if (isBrainPackageReady(id, getBrainModelDir(id))) {
                return { modelId: id, exePath, modelPath: ggufPath }
            }
        }

        throw new Error("No downloaded Tiny Brain GGUF model was found. Download one in Settings -> Smart -> Models.")
    }

    async ensureRunning(requestedModelId?: string): Promise<{ port: number; modelId: string }> {
        const { modelId, exePath, modelPath } = this.resolveModelTarget(requestedModelId)

        if (this.startLock) {
            await this.startLock
            if (this.proc && this.proc.exitCode === null && this.modelPath === modelPath && this.port > 0) {
                this.touchIdleTimer()
                return { port: this.port, modelId: this.modelId }
            }
        }

        if (this.proc && this.proc.exitCode === null && this.modelPath === modelPath && this.port > 0) {
            this.touchIdleTimer()
            return { port: this.port, modelId: this.modelId }
        }

        const bootPromise = (async () => {
            this.stop()
            const runtimeDir = path.dirname(exePath)
            const hasGpuBackend =
                process.platform === "darwin" ||
                fs.existsSync(path.join(runtimeDir, "ggml-cuda.dll")) ||
                fs.existsSync(path.join(runtimeDir, "ggml-vulkan.dll")) ||
                fs.existsSync(path.join(runtimeDir, "libggml-vulkan.so"))

            try {
                return await this.spawnWithLayers(exePath, modelPath, modelId, hasGpuBackend ? 99 : 0)
            } catch (err) {
                if (hasGpuBackend) {
                    console.warn("[LocalLlama] GPU startup failed, falling back to CPU:", (err as Error)?.message || err)
                    this.stop()
                    return await this.spawnWithLayers(exePath, modelPath, modelId, 0)
                }
                throw err
            }
        })()

        this.startLock = bootPromise
        try {
            const port = await bootPromise
            this.touchIdleTimer()
            return { port, modelId: this.modelId }
        } finally {
            if (this.startLock === bootPromise) this.startLock = null
        }
    }

    private async spawnWithLayers(exePath: string, modelPath: string, modelId: string, gpuLayers: number): Promise<number> {
        const port = await allocateFreePort()
        // Keep CPU-only llama-server capped to <=2 physical cores & 3072 ctx so live STT audio & UI always have dedicated CPU headroom
        const threads = gpuLayers > 0
            ? Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2) || 2))
            : Math.max(1, Math.min(2, Math.floor(os.cpus().length / 4) || 2))
        const ctxSize = gpuLayers > 0 ? "4096" : "3072"
        const args = ["-m", modelPath, "--host", "127.0.0.1", "--port", String(port), "-c", ctxSize, "-t", String(threads), "-ngl", String(gpuLayers)]

        const stderrTail: string[] = []
        const proc = spawn(exePath, args, {
            cwd: path.dirname(exePath),
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"]
        })
        try {
            if (proc.pid && typeof os.setPriority === "function" && os.constants?.priority?.PRIORITY_BELOW_NORMAL !== undefined) {
                os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
            }
        } catch {}

        proc.stdout?.on("data", () => {})
        proc.stderr?.on("data", (chunk: Buffer) => {
            const lines = chunk.toString("utf8").trim().split(/\r?\n/).filter(Boolean)
            for (const line of lines) {
                stderrTail.push(line)
                if (stderrTail.length > 8) stderrTail.shift()
            }
        })
        proc.once("exit", () => {
            if (this.proc === proc) {
                this.proc = null
                this.port = 0
                this.modelPath = ""
            }
        })

        this.proc = proc
        this.port = port
        this.modelId = modelId
        this.modelPath = modelPath

        await waitForHealth(port, proc, () => stderrTail.slice(-3).join(" | "))
        return port
    }

    stop() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer)
            this.idleTimer = null
        }
        const proc = this.proc
        this.proc = null
        this.port = 0
        this.modelPath = ""
        if (!proc) return
        try {
            if (proc.exitCode === null) proc.kill("SIGTERM")
        } catch {}
    }
}

const runtime = new LocalLlamaRuntime()

export function stopLocalLlamaServer() {
    runtime.stop()
}

export function stopAllLocalBrains() {
    runtime.stop()
    try {
        const req = http.request(
            { hostname: "127.0.0.1", port: RUST_SMART_PORT, path: "/brain/stop", method: "POST", timeout: 1500 },
            (res) => res.resume()
        )
        req.on("timeout", () => req.destroy())
        req.on("error", () => {})
        req.end()
    } catch {}
}

class LocalLlamaProvider {
    readonly id = "local_llama"
    readonly fallbackModel = DEFAULT_BRAIN_MODEL_ID
    readonly REQUEST_TIMEOUT = 90000

    async fetchModels(_apiKey: string): Promise<ModelOption[]> {
        return listDownloadedBrainModels()
    }

    async testConnection(_apiKey: string, model: string): Promise<{ ok: true } | { ok: false; error: string }> {
        if (!getBrainExecutablePath()) {
            return { ok: false, error: "Download a Tiny Brain model in Settings -> Smart -> Models." }
        }
        const downloaded = listDownloadedBrainModels()
        if (!downloaded.length) {
            return { ok: false, error: "No Tiny Brain model downloaded yet." }
        }
        if (model && !isBrainPackageReady(model)) {
            return { ok: false, error: `Brain model "${model}" is not downloaded yet.` }
        }
        return { ok: true }
    }

    async complete(_apiKey: string, model: string, options: LLMCompletionOptions): Promise<string> {
        const resolvedModel = model && model !== "brain-qwen25-15b" ? model : DEFAULT_BRAIN_MODEL_ID
        // Prefer native Rust FreeShow Smart Brain runtime first (GPU-aware + bounded CPU)
        const rustResult = await tryRustBrainComplete(resolvedModel, options)
        if (rustResult) return rustResult

        const { port, modelId } = await runtime.ensureRunning(resolvedModel)
        const body = buildLocalLlamaCompletionBody(modelId, options)

        try {
            const { data } = await localHttpRequest(port, "/v1/chat/completions", {
                method: "POST",
                body,
                timeout: this.REQUEST_TIMEOUT,
                signal: options.signal
            })

            const choice = data?.choices?.[0]
            if (choice?.message?.refusal) throw new Error(`Request was refused by the model: ${choice.message.refusal}`)
            if (choice?.finish_reason === "length") throw new Error("Response was cut off at the token limit")

            return stripThinkTags(choice?.message?.content || "")
        } catch (err) {
            throw err instanceof Error ? err : new Error(String(err || "Local Brain error"))
        }
    }
}

export const localLlamaProvider = new LocalLlamaProvider()

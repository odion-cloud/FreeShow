import http from "http"
import https from "https"
import type { LLMCompletionOptions } from "../../../../types/ai/Ai"
import type { ModelOption } from "./APIProvider"

export const DEFAULT_OPENAI_COMPAT_URL = "http://localhost:1337/v1"

function normalizeBaseUrl(raw?: string): string {
    const clean = (raw || DEFAULT_OPENAI_COMPAT_URL).trim().replace(/\/+$/, "")
    return clean.endsWith("/v1") ? clean : `${clean}/v1`
}

function requestJson(urlStr: string, opts: { method?: "GET" | "POST"; body?: any; apiKey?: string; timeout?: number; signal?: AbortSignal } = {}): Promise<any> {
    return new Promise((resolve, reject) => {
        const parsed = new URL(urlStr)
        const client = parsed.protocol === "https:" ? https : http
        const payload = opts.body ? JSON.stringify(opts.body) : ""
        const headers: Record<string, string> = {}
        if (payload) {
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = String(Buffer.byteLength(payload))
        }
        if (opts.apiKey?.trim()) {
            headers.Authorization = `Bearer ${opts.apiKey.trim()}`
        }
        const req = client.request(
            {
                hostname: parsed.hostname,
                port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
                path: `${parsed.pathname}${parsed.search}`,
                method: opts.method || "GET",
                timeout: opts.timeout ?? 45000,
                headers
            },
            (res) => {
                const chunks: Buffer[] = []
                res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8")
                    let data: any = {}
                    try {
                        data = text ? JSON.parse(text) : {}
                    } catch {
                        data = { raw: text }
                    }
                    const status = res.statusCode || 0
                    if (status >= 200 && status < 300) resolve(data)
                    else reject(new Error(data?.error?.message || data?.error || `HTTP ${status}`))
                })
            }
        )
        const onAbort = () => req.destroy(new Error("Request aborted"))
        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbort()
                return
            }
            opts.signal.addEventListener("abort", onAbort, { once: true })
        }
        req.on("timeout", () => req.destroy(new Error("Local OpenAI-compatible server timed out")))
        req.on("error", (err) => {
            opts.signal?.removeEventListener("abort", onAbort)
            reject(err)
        })
        req.on("close", () => opts.signal?.removeEventListener("abort", onAbort))
        if (payload) req.write(payload)
        req.end()
    })
}

class OpenAiCompatProvider {
    readonly id = "openai_compat"
    readonly fallbackModel = "default"
    baseUrl = DEFAULT_OPENAI_COMPAT_URL

    async fetchModels(apiKey: string, baseUrl?: string): Promise<ModelOption[]> {
        const root = normalizeBaseUrl(baseUrl || this.baseUrl)
        const data = await requestJson(`${root}/models`, { apiKey, timeout: 6000 })
        const list = Array.isArray(data?.data) ? data.data : []
        return list.map((m: any) => ({ id: String(m.id), name: String(m.id) }))
    }

    async testConnection(apiKey: string, _model: string, baseUrl?: string): Promise<{ ok: true } | { ok: false; error: string }> {
        try {
            await this.fetchModels(apiKey, baseUrl)
            return { ok: true }
        } catch (err: any) {
            return { ok: false, error: err?.message || "Could not reach local OpenAI-compatible server" }
        }
    }

    async complete(apiKey: string, model: string, options: LLMCompletionOptions & { baseUrl?: string }): Promise<string> {
        const root = normalizeBaseUrl(options.baseUrl || this.baseUrl)
        const messages: Array<{ role: string; content: string }> = []
        if (options.systemPrompt) messages.push({ role: "system", content: options.systemPrompt })
        messages.push({ role: "user", content: options.prompt })

        const body: Record<string, any> = {
            model: model || this.fallbackModel,
            messages,
            temperature: options.temperature ?? 0.15,
            max_tokens: options.maxTokens ?? 1024
        }
        if (options.jsonSchema) {
            body.response_format = {
                type: "json_schema",
                json_schema: { name: "response_schema", strict: true, schema: options.jsonSchema }
            }
        }
        const data = await requestJson(`${root}/chat/completions`, {
            method: "POST",
            body,
            apiKey,
            signal: options.signal
        })
        const content = data?.choices?.[0]?.message?.content || ""
        return String(content).replace(/<think>[\s\S]*?<\/think>/gi, "").trim()
    }
}

export const openaiCompatProvider = new OpenAiCompatProvider()


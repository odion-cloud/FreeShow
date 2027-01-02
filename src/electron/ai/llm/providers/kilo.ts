import https from "https"
import type { LLMCompletionOptions } from "../../../../types/ai/Ai"
import type { ModelOption } from "./APIProvider"

export const KILO_GATEWAY_BASE = "https://api.kilo.ai/api/gateway"
export const KILO_DEFAULT_MODEL = "nvidia/nemotron-3.5-lightning:free"

const CURATED_FREE_MODELS: ModelOption[] = [
    { id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron 3.5 Lightning (Free · Fast ~2.8s)" },
    { id: "kilo-auto/free", name: "Kilo Auto Free (Free · Auto-Routed)" },
    { id: "upstage/solar-mini-4-5-free", name: "Upstage Solar Mini 4.5 (Free · Clean Notes)" },
    { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "Nemotron 3 Ultra 550B (Free · Deep Notes)" }
]

function requestKiloJson(
    urlStr: string,
    opts: { method?: "GET" | "POST"; body?: any; apiKey?: string; timeout?: number; signal?: AbortSignal } = {}
): Promise<{ status: number; data: any }> {
    return new Promise((resolve, reject) => {
        const parsed = new URL(urlStr)
        const payload = opts.body ? JSON.stringify(opts.body) : ""
        const headers: Record<string, string> = {
            Accept: "application/json",
            "User-Agent": "FreeShow-Smart/1.0"
        }
        if (payload) {
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = String(Buffer.byteLength(payload))
        }
        if (opts.apiKey?.trim()) {
            headers.Authorization = `Bearer ${opts.apiKey.trim()}`
        }

        const req = https.request(
            {
                hostname: parsed.hostname,
                port: parsed.port || 443,
                path: `${parsed.pathname}${parsed.search}`,
                method: opts.method || "GET",
                timeout: opts.timeout ?? 35000,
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
                    resolve({ status: res.statusCode || 0, data })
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
        req.on("timeout", () => req.destroy(new Error("Kilo Gateway request timed out")))
        req.on("error", (err) => {
            opts.signal?.removeEventListener("abort", onAbort)
            reject(err)
        })
        req.on("close", () => opts.signal?.removeEventListener("abort", onAbort))
        if (payload) req.write(payload)
        req.end()
    })
}

function cleanContent(raw: string): string {
    return String(raw || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .trim()
}

class KiloProvider {
    readonly id = "kilo"
    readonly fallbackModel = KILO_DEFAULT_MODEL

    async fetchModels(apiKey = ""): Promise<ModelOption[]> {
        try {
            const { status, data } = await requestKiloJson(`${KILO_GATEWAY_BASE}/models`, { apiKey, timeout: 7000 })
            if (status < 200 || status >= 300 || !Array.isArray(data?.data)) {
                return CURATED_FREE_MODELS
            }
            const seen = new Set<string>(CURATED_FREE_MODELS.map((m) => m.id))
            const extras: ModelOption[] = []
            for (const m of data.data) {
                const id = String(m?.id || "").trim()
                if (!id || seen.has(id)) continue
                const isFree =
                    id.includes(":free") ||
                    id.includes("-free") ||
                    id === "kilo-auto/free" ||
                    (m?.pricing && String(m.pricing.prompt) === "0" && String(m.pricing.completion) === "0")
                if (!isFree) continue
                // Skip audio/music-only models (e.g. lyria)
                if (/lyria|whisper|tts|embed/i.test(id)) continue
                seen.add(id)
                extras.push({ id, name: `${m.name || id} (Free)` })
            }
            return [...CURATED_FREE_MODELS, ...extras.slice(0, 12)]
        } catch {
            return CURATED_FREE_MODELS
        }
    }

    async testConnection(apiKey = "", _model?: string): Promise<{ ok: true } | { ok: false; error: string }> {
        try {
            const { status } = await requestKiloJson(`${KILO_GATEWAY_BASE}/models`, { apiKey, timeout: 7000 })
            if (status >= 200 && status < 300) return { ok: true }
            return { ok: false, error: `Kilo Gateway returned HTTP ${status}` }
        } catch (err: any) {
            return { ok: false, error: err?.message || "Could not reach Kilo Free Gateway (check internet)" }
        }
    }

    private async invokeOnce(
        apiKey: string,
        model: string,
        options: LLMCompletionOptions,
        disableReasoning: boolean
    ): Promise<{ content: string; status: number; errorMsg?: string }> {
        const messages: Array<{ role: string; content: string }> = []
        let sysPrompt = options.systemPrompt || ""
        if (options.jsonSchema) {
            const schemaHint = `\nReturn ONLY a single valid JSON object matching this schema (no markdown fences, no commentary):\n${JSON.stringify(options.jsonSchema)}`
            sysPrompt = sysPrompt ? `${sysPrompt}\n${schemaHint}` : schemaHint
        }
        if (sysPrompt) messages.push({ role: "system", content: sysPrompt })
        messages.push({ role: "user", content: options.prompt })

        const body: Record<string, any> = {
            model,
            messages,
            temperature: options.temperature ?? 0.2,
            max_tokens: Math.max(options.maxTokens ?? 1024, 1200)
        }
        if (disableReasoning) {
            body.reasoning = { effort: "none" }
        }
        if (options.jsonSchema) {
            body.response_format = { type: "json_object" }
        }

        const { status, data } = await requestKiloJson(`${KILO_GATEWAY_BASE}/chat/completions`, {
            method: "POST",
            body,
            apiKey,
            signal: options.signal,
            timeout: 35000
        })

        if (status < 200 || status >= 300) {
            const errorMsg = data?.error?.message || data?.error || `HTTP ${status}`
            return { content: "", status, errorMsg: String(errorMsg) }
        }

        const content = cleanContent(data?.choices?.[0]?.message?.content || "")
        return { content, status }
    }

    async complete(apiKey: string, model: string, options: LLMCompletionOptions): Promise<string> {
        const primaryModel = model || this.fallbackModel
        let res = await this.invokeOnce(apiKey, primaryModel, options, true)

        // Some free reasoning endpoints require reasoning enabled -> retry without reasoning:none
        if (res.status === 400 && res.errorMsg && /reasoning/i.test(res.errorMsg)) {
            res = await this.invokeOnce(apiKey, primaryModel, options, false)
        }

        if (res.content) return res.content

        // Failover once to our fastest verified free model if an upstream auto-routed backend returned empty or errored
        const backupModel = primaryModel === KILO_DEFAULT_MODEL ? "upstage/solar-mini-4-5-free" : KILO_DEFAULT_MODEL
        const backup = await this.invokeOnce(apiKey, backupModel, options, true)
        if (backup.content) return backup.content

        throw new Error(res.errorMsg || backup.errorMsg || "Kilo Free Gateway returned an empty response")
    }
}

export const kiloProvider = new KiloProvider()

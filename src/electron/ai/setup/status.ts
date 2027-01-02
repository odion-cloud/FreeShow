import type { EngineStatus } from "../../../types/ai/Ai"
import { getLLMProvider } from "../llm/llmProviders"
import { getAiKey } from "./aiKeys"
import { LocalModelManager } from "./LocalModelManager"
import { STT_MODEL_REGISTRY } from "./models/sttModelRegistry"

async function checkConnectionStatus(providerId: "kilo" | "local_llama" | "ollama" | "anthropic" | "openai" | "google", key: string, modelId: string): Promise<EngineStatus> {
    try {
        const provider = getLLMProvider(providerId)
        if (!provider) return { ready: false, error: `Provider ${providerId} unavailable` }
        const result = await provider.testConnection(key, modelId)
        return "error" in result ? { ready: false, error: result.error } : { ready: result.ok }
    } catch (err: any) {
        return { ready: false, error: err?.message || "Connection check failed" }
    }
}

export async function aiGetModelStatus(data?: { engineId?: string; modelId?: string; customPath?: string }) {
    const status: Record<string, EngineStatus> = {}
    const { engineId: id, modelId = "", customPath } = data || {}

    const sttPackages = Object.keys(STT_MODEL_REGISTRY)
    for (const pkgId of sttPackages) {
        if (!id || id === pkgId) {
            try {
                status[pkgId] = await LocalModelManager.getStatus(pkgId, modelId, customPath)
            } catch (err: any) {
                status[pkgId] = { ready: false, error: err?.message || "Status check failed" }
            }
        }
    }

    const cloudSttMap: Array<{ engineId: string; keyId: "deepgram" | "speechmatics" | "assemblyai" | "elevenlabs" | "groq" | "openai"; label: string }> = [
        { engineId: "deepgram-nova-3", keyId: "deepgram", label: "Deepgram" },
        { engineId: "speechmatics-realtime", keyId: "speechmatics", label: "Speechmatics" },
        { engineId: "assemblyai-v3", keyId: "assemblyai", label: "AssemblyAI" },
        { engineId: "elevenlabs-scribe-live", keyId: "elevenlabs", label: "ElevenLabs" },
        { engineId: "groq-whisper-turbo", keyId: "groq", label: "Groq" },
        { engineId: "openai-transcribe", keyId: "openai", label: "OpenAI" }
    ]
    for (const c of cloudSttMap) {
        if (!id || id === c.engineId) {
            const key = getAiKey(c.keyId)
            status[c.engineId] = key ? { ready: true } : { ready: false, error: `Enter your ${c.label} API key in Settings → Smart → Configuration` }
        }
    }

    if (!id || id === "kilo") {
        status.kilo = await checkConnectionStatus("kilo", getAiKey("kilo") || "", modelId)
    }

    if (!id || id === "local_llama") {
        status.local_llama = await checkConnectionStatus("local_llama", "", modelId)
    }

    if (!id || id === "ollama") {
        status.ollama = await checkConnectionStatus("ollama", "", modelId)
    }

    const remoteProviders = ["anthropic", "openai", "google"] as const
    for (const providerId of remoteProviders) {
        if (!id || id === providerId) {
            const key = getAiKey(providerId)
            if (!key) {
                status[providerId] = { ready: false } // No API Key set
                continue
            }

            status[providerId] = await checkConnectionStatus(providerId, key, modelId)
        }
    }

    return status
}

import type { AiKeyId } from "../../../types/ai/Ai"
import { getStoreValue, setStoreValue } from "../../data/store"
import { getLLMProvider } from "../llm/llmProviders"

export function getAiKey(providerId: AiKeyId): string {
    const secrets = getStoreValue({ file: "ACCESS", key: "secrets" }) || {}
    return secrets.aiProviders?.[providerId] || ""
}

async function testDeepgramKey(key: string): Promise<boolean> {
    if (!key?.trim()) return false
    try {
        const res = await fetch("https://api.deepgram.com/v1/projects", {
            headers: { Authorization: `Token ${key.trim()}` }
        })
        return res.status !== 401 && res.status !== 403
    } catch {
        // Fallback: allow saving non-empty key if offline during setup
        return key.trim().length > 12
    }
}

async function testSpeechmaticsKey(key: string): Promise<boolean> {
    if (!key?.trim()) return false
    try {
        const res = await fetch("https://asr.api.speechmatics.com/v2/jobs?limit=1", {
            headers: { Authorization: `Bearer ${key.trim()}` }
        })
        return res.status !== 401 && res.status !== 403
    } catch {
        return key.trim().length > 10
    }
}

async function testAssemblyAiKey(key: string): Promise<boolean> {
    if (!key?.trim()) return false
    try {
        const res = await fetch("https://api.assemblyai.com/v2/transcript?limit=1", {
            headers: { Authorization: key.trim() }
        })
        return res.status !== 401 && res.status !== 403
    } catch {
        return key.trim().length > 10
    }
}

async function testElevenLabsKey(key: string): Promise<boolean> {
    if (!key?.trim()) return false
    try {
        const res = await fetch("https://api.elevenlabs.io/v1/user", {
            headers: { "xi-api-key": key.trim() }
        })
        return res.status !== 401 && res.status !== 403
    } catch {
        return key.trim().length > 10
    }
}

async function testGroqKey(key: string): Promise<boolean> {
    if (!key?.trim()) return false
    try {
        const res = await fetch("https://api.groq.com/openai/v1/models", {
            headers: { Authorization: `Bearer ${key.trim()}` }
        })
        return res.status !== 401 && res.status !== 403
    } catch {
        return key.trim().length > 10
    }
}

export async function setAiKey(data: { providerId: AiKeyId; key: string }) {
    if (data.providerId === "deepgram") {
        const ok = await testDeepgramKey(data.key)
        if (!ok) return false
    } else if (data.providerId === "speechmatics") {
        const ok = await testSpeechmaticsKey(data.key)
        if (!ok) return false
    } else if (data.providerId === "assemblyai") {
        const ok = await testAssemblyAiKey(data.key)
        if (!ok) return false
    } else if (data.providerId === "elevenlabs") {
        const ok = await testElevenLabsKey(data.key)
        if (!ok) return false
    } else if (data.providerId === "groq") {
        const ok = await testGroqKey(data.key)
        if (!ok) return false
    } else {
        const result = await getLLMProvider(data.providerId).testConnection(data.key, "")
        if ("error" in result) return false
    }

    const secrets = getStoreValue({ file: "ACCESS", key: "secrets" }) || {}
    const aiProviders = { ...(secrets.aiProviders || {}) }

    if (data.key) aiProviders[data.providerId] = data.key.trim()
    else delete aiProviders[data.providerId]

    setStoreValue({ file: "ACCESS", key: "secrets", value: { ...secrets, aiProviders } })
    return true
}

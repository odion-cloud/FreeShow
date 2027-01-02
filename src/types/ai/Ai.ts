export type AIProviderId = "kilo" | "local_llama" | "openai_compat" | "ollama" | "anthropic" | "openai" | "google"
export type AiKeyId = AIProviderId | "deepgram" | "speechmatics" | "assemblyai" | "elevenlabs" | "groq"
export type AiFeatureState = "starting" | "listening" | "paused" | "stopped" | "error" | "llm_paused"
export type SanctuaryScene = "speech" | "music_mixed" | "worship" | "crowd_reaction" | "prayer"

export interface SceneMeta {
    scene: SanctuaryScene
    confidence: number
    subLabel?: string
    crowdCount: number
    speakerMatch?: number
    changedAt: number
}

export interface DetectionQueueItem {
    id: string
    kind: "scripture" | "point"
    rawText: string
    polishedText: string
    scriptures: string[]
    origin: "live" | "note" | "quote"
    timestamp: number
    confidence: number
}

export interface AiFeatureStatus {
    state: AiFeatureState
    message?: string
    keyless?: boolean
}

export interface MatchResult {
    type: "scripture" | "scripture_version" | "lyrics" | "quote" | "announcement" | "empty"
    content: string // "scripture" = reference (e.g., "Genesis 1:1")
    confidence: number // 1-100

    scriptureMatchType?: "content"
    scriptureTranslation?: string
    scriptureIsNewTranslation?: boolean
    alternatives?: Array<{ content: string; label?: string; confidence?: number }>
}

export interface AiSuggestion {
    id: string
    action: string
    content: string
    timestamp: number
    confidence: number
    trigger?: () => void

    scriptureTranslation?: string
    scriptures?: string[]
    alternatives?: Array<{ content: string; label?: string; confidence?: number }>
}

// models

export interface EngineStatus {
    ready: boolean
    error?: string
    unsupported?: boolean

    localPath?: string | null
    downloadedModels?: string[]
}

export interface AiSetupOptions {
    action: "download" | "cancel" | "delete" | "verify" | "stop_brain"
    engineId: string
    modelId?: string
    customPath?: string
}

export interface LLMCompletionOptions {
    systemPrompt?: string
    prompt: string
    jsonSchema?: any
    temperature?: number
    maxTokens?: number
    signal?: AbortSignal
}

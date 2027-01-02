export type SttMode = "streaming"
export type SttInputProfile = "mic" | "room" | "soundboard"
export type SttTranscriptStyle = "clean" | "verbatim"
export type DenoiserMode = "off" | "gtcrn" | "dpdfnet"
export type WorshipDetectorMode = "off" | "dsp" | "yamnet"
export interface AudioHealthMetrics {
    denoiser: DenoiserMode
    bypassed: boolean
    hasBaseline?: boolean
    snrInDb: number
    snrOutDb: number
    noiseAttenDb: number
    speechDeltaDb: number
    status: "green" | "amber" | "red"
    label: string
    updatedAt: number
}
export type SttModelVariant =
    | "speechmatics-realtime"
    | "assemblyai-v3"
    | "elevenlabs-scribe-live"
    | "deepgram-nova-3"
    | "groq-whisper-turbo"
    | "openai-transcribe"
    | "peel-listen-1"
    | "tinyasr-en"
    | "sherpa-parakeet-v2-en"
    | "cohere-nano-q4"
    | "earshot-nano-q4"

export interface AiPanelFlushSettings {
    /** Max words kept visible in Live Transcript panel (0 = full 10k char buffer). Full sermon archive is always preserved for Summary Notes. */
    transcriptMaxWords?: number
    /** Auto-expire Detection Queue entries older than N seconds (0 = manual clear only). */
    queueMaxAgeSec?: number
    /** Max entries kept in Activity Timeline (0 = 250 max safety cap). */
    activityMaxItems?: number
    /** Max structured sections retained in Summary Notes (0 = full sermon outline). */
    notesMaxSections?: number
}

export type CustomVoiceAction =
    | "next_verse"
    | "prev_verse"
    | "next_chapter"
    | "prev_chapter"
    | "back_to_previous"
    | "next_slide"
    | "prev_slide"
    | "clear_scripture"
    | "switch_translation"

export interface CustomVoiceCommand {
    id: string
    phrase: string
    action: CustomVoiceAction
    targetBibleId?: string
}

export interface AiSettings {
    enabled?: boolean
    stt?: SttSettings
    llm?: LlmSettings

    scripture?: AiScriptureSettings

    // Smart UI, detection & summary notes preferences
    bibleId?: string
    /** Optional FreeShow template ID used when Smart projects scripture (empty = Scripture Drawer default). */
    scriptureTemplateId?: string
    /** Optional FreeShow template ID used when Smart projects sermon points (empty = dark slide, "__same_as_scripture__" = match Scripture template). */
    pointTemplateId?: string
    /** Allow active AI Brain to asynchronously repair misheard Bible citations off the live STT hot path. */
    brainScriptureRepair?: boolean
    detectPoints?: boolean
    verseDisplayMode?: "auto" | "manual"
    autoNotes?: boolean
    autoAdvance?: boolean
    autoProject?: boolean
    autoTranslate?: boolean
    instructions?: string

    // Navigation & scene presentation controls
    navigateOnScripture?: boolean
    navigateOnShowCreate?: boolean
    allowScriptureDuringPrayer?: boolean
    autoSavePointsToShow?: boolean

    // Super Smart autonomous local tech-team operator (zero-credit, <28ms reflex engine)
    superSmart?: boolean
    superSmartMode?: "guide" | "assist" | "autonomous"

    // Low-RAM / Real-time resource controls (both default OFF to save RAM & CPU during live preaching)
    realtimeLlmDetection?: boolean
    realtimeBroadcast?: boolean

    // Custom spoken voice commands mapped to FreeShow actions
    customVoiceCommands?: CustomVoiceCommand[]

    // Per-panel memory & auto-flush limits
    autoFlush?: AiPanelFlushSettings
}

interface SttSettings {
    micDeviceId?: string

    engine?: string
    modelVariant?: SttModelVariant
    transcriptStyle?: SttTranscriptStyle
    language?: string
    strictEnglishGuard?: boolean
    mode?: SttMode
    inputProfile?: SttInputProfile
    ignoreInternalAudio?: boolean
    recordMicrophone?: boolean
    recordSystemAudio?: boolean
    autoStartOnLaunch?: boolean
    transcriptDisplayMode?: "word_streaming" | "complete_sentences"
    noiseSuppression?: boolean
    denoiserMode?: DenoiserMode
    vadSensitivity?: number
    voiceLockEnabled?: boolean
    voiceLockThreshold?: number
    voiceIsolation?: boolean
    worshipGate?: boolean
    worshipMode?: WorshipDetectorMode
    crowdReactionFilter?: boolean
    prayerModeDetection?: boolean
    allowScriptureDuringPrayer?: boolean
    /** Microphone sensitivity gain in dB (-12 to +18, 0 = unity). Adjusted live without reloading audio stream. */
    micGainDb?: number
    pastorNames?: string[]
    customChurchTerms?: string[]
    speechmaticsRegion?: "global" | "eu" | "us" | "au"
    assemblyRegion?: "global" | "us" | "eu"
    // per-engine options
    engineOptions?: {
        [key: string]: SttEngineOptions
    }
}

export interface SttEngineOptions {
    customPath?: string

    language?: string // transcription language
    strictEnglishGuard?: boolean
    model?: string
    customModelPath?: string
    transcriptStyle?: SttTranscriptStyle
    mode?: SttMode
    inputProfile?: SttInputProfile
    ignoreInternalAudio?: boolean
    recordMicrophone?: boolean
    recordSystemAudio?: boolean
    autoStartOnLaunch?: boolean
    transcriptDisplayMode?: "word_streaming" | "complete_sentences"
    noiseSuppression?: boolean
    denoiserMode?: DenoiserMode
    denoiserModelPath?: string
    voiceIsolation?: boolean
    vadSensitivity?: number
    worshipGate?: boolean
    worshipMode?: WorshipDetectorMode
    crowdReactionFilter?: boolean
    prayerModeDetection?: boolean
    /** Microphone sensitivity gain in dB (-12 to +18, 0 = unity). Adjusted live without reloading audio stream. */
    micGainDb?: number
    pastorNames?: string[]
    customChurchTerms?: string[]
    keyterms?: string[]
    speechmaticsRegion?: "global" | "eu" | "us" | "au"
    assemblyRegion?: "global" | "us" | "eu"

    // WIP interpretationMode
    interpretationMode?: boolean
    listenLanguage?: string
    spokenLanguages?: string[]
}

interface LlmSettings {
    provider?: string
    model?: string
    baseUrl?: string
}

export type ConfidenceLevels = "ask" | "highest" | "high" | "medium"
interface AiScriptureSettings {
    confidence?: ConfidenceLevels
    /** Default true when auto-present is enabled so "verse 2", "next verse", "go back" project immediately; set false for Queue-only Armed preview. */
    autoPresentContextual?: boolean
    /** Legacy alias kept for settings backward compatibility */
    autoPlayContextual?: boolean
}

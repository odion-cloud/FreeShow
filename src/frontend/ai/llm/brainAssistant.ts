import { getLLMManager } from "./llmManager"
import { TEXT_CORRECTION_PROMPT } from "./prompts"
export { applyPersonalDictionary } from "./personalDictionary"

export type BrainOperatorToolName =
    | "present_scripture"
    | "open_show"
    | "create_slide_point"
    | "generate_show_from_summary"
    | "clear_slide"
    | "clear_all"
    | "next_slide"
    | "prev_slide"

export interface BrainPlannedAction {
    tool: BrainOperatorToolName
    reference?: string
    query?: string
    title?: string
    body?: string
}

export interface BrainOperatorPlan {
    actions: BrainPlannedAction[]
    confidence: number
}

const OPERATOR_PLAN_SCHEMA = {
    type: "object",
    properties: {
        confidence: { type: "number" },
        actions: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    tool: {
                        type: "string",
                        enum: [
                            "present_scripture",
                            "open_show",
                            "create_slide_point",
                            "generate_show_from_summary",
                            "clear_slide",
                            "clear_all",
                            "next_slide",
                            "prev_slide"
                        ]
                    },
                    reference: { type: "string" },
                    query: { type: "string" },
                    title: { type: "string" },
                    body: { type: "string" }
                },
                required: ["tool"]
            }
        }
    },
    required: ["confidence", "actions"]
}

const SCRIPTURE_REPAIR_SCHEMA = {
    type: "object",
    properties: {
        reference: { type: "string" },
        correctedText: { type: "string" },
        confidence: { type: "number" }
    },
    required: ["confidence"]
}

let lastRepairAt = 0
let repairInFlight = false
const SUSPICIOUS_REF_RE =
    /\b(?:genesis|exodus|leviticus|numbers|deuteronomy|joshua|judges|ruth|samuel|kings|chronicles|ezra|nehemiah|esther|job|psalm|psalms|some|sam|proverbs|ecclesiastes|isaiah|jeremiah|lamentations|ezekiel|daniel|hosea|joel|amos|jonah|micah|nahum|habakkuk|zephaniah|haggai|zechariah|malachi|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|titus|philemon|hebrews|james|peter|jude|revelation|chapter|verse|ver|1\s*[o0]\s*\d)\b/i

/**
 * Compact L2 Brain scripture/text repair for garbled or ambiguous citations
 * (e.g. "psalm 1 0 3 verse 3", "some 23 verse 1", "Isaiah 29 verse 1 and 12" -> "Isaiah 29:11-12").
 * Runs strictly off the hot path with a 2.5s cooldown & in-flight lock.
 */
export async function tryBrainScriptureRepair(
    line: string,
    activeRef?: string | null
): Promise<{ reference?: string; correctedText?: string; confidence: number } | null> {
    const clean = (line || "").trim()
    if (clean.length < 10 || !SUSPICIOUS_REF_RE.test(clean)) return null
    const llm = getLLMManager()
    if (!llm || repairInFlight) return null
    const now = Date.now()
    if (now - lastRepairAt < 2500) return null
    lastRepairAt = now
    repairInFlight = true

    try {
        const res = await llm.request<{ reference?: string; correctedText?: string; confidence?: number }>({
            systemPrompt:
                "You repair garbled church sermon speech-to-text for Bible references ONLY. Return valid JSON. Fix ASR homophones and number splits (e.g., 'some 1 0 3 verse 1' -> 'Psalm 103:1', 'Isaiah 29 verse 1 and 12' -> 'Isaiah 29:11-12', 'Ephesians 8 verse 9' is impossible since Ephesians has 6 chapters -> check if another book fits or return confidence 0). Always return exact canonical 'Book Chapter:Verse' (or 'Book Chapter:V1-V2'). If no valid Bible reference is clearly intended, return confidence 0.",
            jsonSchema: SCRIPTURE_REPAIR_SCHEMA,
            temperature: 0.05,
            maxTokens: 120,
            prompt: `Current slide: ${activeRef || "none"}\nTranscript: ${clean}`
        })
        if (!res || typeof res.confidence !== "number" || res.confidence < 88) return null
        return {
            reference: res.reference?.trim() || undefined,
            correctedText: res.correctedText?.trim() || undefined,
            confidence: Math.min(98, Math.round(res.confidence))
        }
    } catch {
        return null
    } finally {
        repairInFlight = false
    }
}

/**
 * L2 Local Brain multi-step tool planner (inspired by divemakeup's L0->L2 escalation).
 * Handles natural-language FreeShow commands like:
 * "find the thanksgiving song, create a slide for point 2, and open Psalm 103"
 */
export async function planBrainOperatorActions(
    spokenCommand: string,
    availableShowNames: string[],
    hasSummaryNotes: boolean
): Promise<BrainOperatorPlan | null> {
    const llm = getLLMManager()
    if (!llm) return null
    const clean = (spokenCommand || "").trim()
    if (clean.length < 8) return null

    const showSample = availableShowNames.slice(0, 40).join(", ")
    try {
        const res = await llm.request<BrainOperatorPlan>({
            systemPrompt:
                "You are FreeShow's local tech-team operator. Convert the spoken operator request into a JSON array of tool calls. Only return actions explicitly requested. Confidence is 0.0 to 1.0; return 0 if unsure or if it is normal preaching.",
            jsonSchema: OPERATOR_PLAN_SCHEMA,
            temperature: 0.05,
            maxTokens: 256,
            prompt: `Available shows: ${showSample || "(none)"}\nSummary notes ready: ${hasSummaryNotes ? "yes" : "no"}\nRequest: ${clean}`
        })
        if (!res || !Array.isArray(res.actions) || !res.actions.length) return null
        if (typeof res.confidence !== "number" || res.confidence < 0.8) return null
        return { actions: res.actions.slice(0, 5), confidence: res.confidence }
    } catch {
        return null
    }
}

/**
 * Lightweight fail-open grammar/ASR cleanup (inspired by cthboss001/texai).
 * Polishes committed sermon note prose asynchronously off the live STT hot path;
 * returns null on any error, empty output, or runaway length so callers keep original text cleanly.
 */
export async function polishNoteTextWithBrain(rawText: string): Promise<string | null> {
    const clean = (rawText || "").trim()
    if (clean.length < 24 || clean.length > 1800) return null
    const llm = getLLMManager()
    if (!llm) return null

    try {
        const res = await llm.request<string>({
            systemPrompt: TEXT_CORRECTION_PROMPT,
            temperature: 0.1,
            maxTokens: Math.min(512, Math.max(96, Math.ceil(clean.length / 3) + 64)),
            prompt: clean
        })
        const out = typeof res === "string" ? res.trim() : ""
        if (!out || out.length < Math.floor(clean.length * 0.45) || out.length > Math.ceil(clean.length * 1.65) + 80) {
            return null
        }
        // Reject prompt-echo or instruction leaks
        if (/fix grammar|return only the corrected|speech-to-text errors/i.test(out)) return null
        return out
    } catch {
        return null
    }
}


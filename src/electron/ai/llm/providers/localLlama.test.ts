import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
    app: {
        getPath: () => ""
    }
}))

vi.mock("../../../utils/requests", () => ({
    fetchRequest: vi.fn()
}))

import { buildLocalLlamaCompletionBody, isQwen3ModelId, stopLocalLlamaServer, stripThinkTags } from "./localLlama"

describe("LocalLlamaProvider helpers", () => {
    it("identifies Qwen3 models and attaches non-thinking flags cleanly", () => {
        expect(isQwen3ModelId("brain-qwen3-06b")).toBe(true)
        expect(isQwen3ModelId("brain-qwen25-05b")).toBe(false)

        const qwen3Body = buildLocalLlamaCompletionBody("brain-qwen3-06b", {
            systemPrompt: "You are a church outline formatter.",
            prompt: "Praise God",
            jsonSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }
        })

        expect(qwen3Body.model).toBe("brain-qwen3-06b")
        expect(qwen3Body.chat_template_kwargs).toEqual({ enable_thinking: false })
        expect(qwen3Body.reasoning_format).toBeUndefined()
        expect(qwen3Body.response_format).toEqual({
            type: "json_schema",
            json_schema: {
                name: "response_schema",
                strict: true,
                schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }
            }
        })

        const qwen25Body = buildLocalLlamaCompletionBody("brain-qwen25-05b", { prompt: "Hello" })
        expect(qwen25Body.chat_template_kwargs).toBeUndefined()
        expect(qwen25Body.repeat_penalty).toBe(1.08)
        expect(qwen25Body.repeat_last_n).toBe(64)
        expect(qwen25Body.frequency_penalty).toBeUndefined()
        expect(qwen25Body.presence_penalty).toBeUndefined()
        expect(qwen25Body.temperature).toBe(0.15)
    })

    it("strips accidental <think> blocks cleanly before JSON parsing", () => {
        expect(stripThinkTags('<think>internal reasoning</think>\n{"title":"Gratitude"}')).toBe('{"title":"Gratitude"}')
    })

    it("safely no-ops stopLocalLlamaServer when no server process is active", () => {
        expect(() => stopLocalLlamaServer()).not.toThrow()
    })
})


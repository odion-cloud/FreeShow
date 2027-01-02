import { get } from "svelte/store"
import { uid } from "uid"
import { addAiActivityLog, ai, aiSttStatus, drawerTabsData, scriptures, summaryNote, type SummaryNoteDocument, type SummaryNoteVerseQuote } from "../../stores"
import { newToast } from "../../utils/common"
import { getLLMManager } from "../llm/llmManager"
import { polishNoteTextWithBrain } from "../llm/brainAssistant"
import { SERMON_NOTE_PROMPT, SERMON_NOTE_SCHEMA } from "../llm/prompts"
import { aiRealtimeClient } from "../realtimeSocket"
import { BibleCacheManager } from "../scripture/BibleCacheManager"
import {
    dedupeConsecutiveTranscriptLines,
    diagnoseLlmNoteDocument,
    formatTranscriptAsTextbookNote,
    isValidLlmNoteDocument,
    noteDocumentToHtml,
    noteDocumentToPlainText,
    noteSectionToPlainText,
    polishSermonPointEntries,
    repairSermonAsrText,
    sanitizeLlmNoteDocument
} from "./noteFormatter"

export { dedupeConsecutiveTranscriptLines, diagnoseLlmNoteDocument, formatTranscriptAsTextbookNote, isValidLlmNoteDocument, noteDocumentToHtml, noteDocumentToPlainText, noteSectionToPlainText, polishSermonPointEntries, sanitizeLlmNoteDocument }

type ExtractedPointsSink = (points: Array<{ text: string; scriptures?: string[] }>, showTitle?: string) => void
type ThematicScripturesSink = (refs: string[]) => void
let extractedPointsSink: ExtractedPointsSink | null = null
let thematicScripturesSink: ThematicScripturesSink | null = null

export function setSummaryPointsSink(sink: ExtractedPointsSink | null) {
    extractedPointsSink = sink
}

export function setThematicScripturesSink(sink: ThematicScripturesSink | null) {
    thematicScripturesSink = sink
}

function resolvePreferredBibleId(): string {
    const activeAi = get(ai)
    const tabBible = get(drawerTabsData)?.scripture?.activeSubTab
    const available = get(scriptures) || {}
    if (activeAi?.bibleId && available[activeAi.bibleId] && !available[activeAi.bibleId]?.api) return activeAi.bibleId
    if (tabBible && available[tabBible] && !available[tabBible]?.api) return tabBible
    return Object.keys(available).find((id) => !available[id]?.api) || ""
}

function hydrateVerseQuotesSync(doc: SummaryNoteDocument): SummaryNoteDocument {
    const bibleId = resolvePreferredBibleId()
    if (!bibleId || !doc.sections.length) return doc
    return {
        ...doc,
        sections: doc.sections.map((sec) => {
            if (!sec.scriptures?.length) return sec
            const quotes: SummaryNoteVerseQuote[] = []
            for (const ref of sec.scriptures.slice(0, 3)) {
                const text = BibleCacheManager.getVerseText(bibleId, ref)
                if (text) quotes.push({ ref, text })
            }
            return quotes.length ? { ...sec, verseQuotes: quotes } : sec
        })
    }
}

async function hydrateVerseQuotesAsync(doc: SummaryNoteDocument): Promise<SummaryNoteDocument> {
    const bibleId = resolvePreferredBibleId()
    if (!bibleId || !doc.sections.length) return doc
    const updatedSections = await Promise.all(
        doc.sections.map(async (sec) => {
            if (!sec.scriptures?.length) return sec
            const quotes: SummaryNoteVerseQuote[] = []
            for (const ref of sec.scriptures.slice(0, 3)) {
                const text = await BibleCacheManager.getVerseTextAsync(bibleId, ref)
                if (text) quotes.push({ ref, text })
            }
            return quotes.length ? { ...sec, verseQuotes: quotes } : sec
        })
    )
    return { ...doc, sections: updatedSections }
}

function applyNotesSectionCap(doc: SummaryNoteDocument): SummaryNoteDocument {
    const cap = get(ai)?.autoFlush?.notesMaxSections
    if (typeof cap === "number" && cap > 0 && doc.sections.length > cap) {
        return { ...doc, sections: doc.sections.slice(-cap) }
    }
    return doc
}

export async function generateSummaryNote(
    transcriptText: string,
    opts?: { instructions?: string; refineRequest?: string; existingNote?: SummaryNoteDocument | null }
): Promise<SummaryNoteDocument> {
    const clean = (transcriptText || "").trim()
    const sourceWords = clean.split(/\s+/).filter(Boolean).length

    const llm = getLLMManager()
    if (!llm || !clean) {
        return applyNotesSectionCap(hydrateVerseQuotesSync(formatTranscriptAsTextbookNote(clean)))
    }

    const deduped = dedupeConsecutiveTranscriptLines(clean)
    const preparedTranscript = repairSermonAsrText(deduped) || deduped
    const isLocalBrain = llm.providerId === "local_llama"
    const maxTranscriptChars = isLocalBrain ? 3400 : 9000
    const budgetedTranscript = preparedTranscript.slice(-maxTranscriptChars)

    const guidance = [opts?.instructions?.trim(), opts?.refineRequest?.trim()].filter(Boolean).join("\n")
    const rawExisting = opts?.refineRequest && opts.existingNote ? noteDocumentToPlainText(opts.existingNote) : ""
    const existingContext = rawExisting ? `\n\n[Current Notes]:\n${isLocalBrain ? rawExisting.slice(-1000) : rawExisting}` : ""
    const prompt = `${guidance ? `[Formatting Guidance]:\n${guidance}\n\n` : ""}[Live Transcript]:\n${budgetedTranscript}${existingContext}`

    try {
        const res = await llm.request<{
            title?: string
            seriesFocus?: string
            anchorScripture?: string
            subtitle?: string
            closingDeclaration?: string
            points?: Array<{ text?: string; scriptures?: string[] }>
            sections?: Array<{ heading?: string; subheading?: string; bullets?: string[]; paragraphs?: string[]; scriptures?: string[] }>
        }>({
            systemPrompt: SERMON_NOTE_PROMPT,
            jsonSchema: SERMON_NOTE_SCHEMA,
            maxTokens: isLocalBrain ? 768 : 1024,
            prompt
        })

        if (res?.title && Array.isArray(res.sections) && res.sections.length) {
            const rawDoc: SummaryNoteDocument = {
                title: res.title.trim(),
                seriesFocus: res.seriesFocus?.trim() || undefined,
                anchorScripture: res.anchorScripture?.trim() || undefined,
                subtitle: res.subtitle?.trim() || undefined,
                closingDeclaration: res.closingDeclaration?.trim() || undefined,
                updatedAt: Date.now(),
                sourceWords,
                mode: "llm",
                sections: res.sections.map((s) => ({
                    id: uid(5),
                    heading: (s.heading || "Key Point").trim(),
                    subheading: s.subheading?.trim() || undefined,
                    bullets: Array.isArray(s.bullets) ? s.bullets.map((b) => b.trim()).filter(Boolean) : undefined,
                    paragraphs: (Array.isArray(s.paragraphs) ? s.paragraphs : []).map((p) => p.trim()).filter(Boolean),
                    scriptures: Array.isArray(s.scriptures) ? s.scriptures.filter(Boolean) : undefined
                })),
                points: Array.isArray(res.points)
                    ? res.points
                          .map((p) => ({
                              text: (p.text || "").trim(),
                              scriptures: Array.isArray(p.scriptures) ? p.scriptures.filter(Boolean) : undefined
                          }))
                          .filter((p) => p.text.length >= 6)
                    : undefined
            }
            const sanitizedDoc = sanitizeLlmNoteDocument(rawDoc, preparedTranscript)
            const diag = diagnoseLlmNoteDocument(sanitizedDoc, preparedTranscript)
            if (diag.valid) {
                return applyNotesSectionCap(await hydrateVerseQuotesAsync(sanitizedDoc))
            }
            console.warn(`[SummaryNotes] Rejected LLM note (${diag.reason}); falling back to local textbook formatter`)
        }
    } catch (err) {
        console.warn("[SummaryNotes] Falling back to local textbook formatter:", err)
    }

    // Fail-open texAi-style polish: if structured JSON note failed on a small local Brain,
    // still polish the deterministic textbook paragraphs cleanly so Brain actively fixes grammar & ASR typos.
    const fallbackDoc = formatTranscriptAsTextbookNote(clean)
    if (fallbackDoc.sections.length > 0 && fallbackDoc.sections.length <= 4) {
        let polishedAny = false
        const polishedSections = await Promise.all(
            fallbackDoc.sections.map(async (sec) => {
                if (!sec.paragraphs.length) return sec
                const joined = sec.paragraphs.join("\n\n")
                const fixed = await polishNoteTextWithBrain(joined)
                if (!fixed || fixed === joined) return sec
                polishedAny = true
                return {
                    ...sec,
                    paragraphs: fixed
                        .split(/\n{2,}/)
                        .map((p) => p.trim())
                        .filter(Boolean)
                }
            })
        )
        if (polishedAny) {
            const nextDoc: SummaryNoteDocument = { ...fallbackDoc, mode: "llm", sections: polishedSections }
            return applyNotesSectionCap(await hydrateVerseQuotesAsync(nextDoc))
        }
    }

    return applyNotesSectionCap(hydrateVerseQuotesSync(fallbackDoc))
}

export async function copyTextToClipboard(text: string, label = "Text"): Promise<void> {
    if (!text.trim()) return
    await navigator.clipboard.writeText(text)
    newToast(`${label} copied to clipboard`)
}

let liveTimer: ReturnType<typeof setTimeout> | null = null
let liveUserLocked = false
let lastLocalNoteWords = 0
let lastLocalNoteAt = 0
let lastLlmNoteWords = 0
let lastLlmNoteAt = 0
let llmInFlight = false
let lastNoteLogAt = 0
let lockedSessionTitle: string | null = null
let pendingTranscriptText = ""
let pendingInstructions: string | undefined

export function setSummaryNotesLockedByUser(locked: boolean) {
    liveUserLocked = locked
}

export function resetLiveSummaryNotesState() {
    if (liveTimer) {
        clearTimeout(liveTimer)
        liveTimer = null
    }
    liveUserLocked = false
    lastLocalNoteWords = 0
    lastLocalNoteAt = 0
    lastLlmNoteWords = 0
    lastLlmNoteAt = 0
    lastNoteLogAt = 0
    lockedSessionTitle = null
    pendingTranscriptText = ""
    pendingInstructions = undefined
}

/**
 * Streams textbook-structured sermon notes off the synchronous STT hot path via a debounced timer
 * (scaling smoothly up to 60+ min sermons without Tiptap DOM thrashing or local LLM CPU starvation).
 */
export function scheduleLiveSummaryNotes(transcriptText: string, instructions?: string) {
    if (liveUserLocked) return
    const clean = (transcriptText || "").trim()
    if (!clean) return

    pendingTranscriptText = clean
    pendingInstructions = instructions

    const applyLocalUpdate = () => {
        liveTimer = null
        if (liveUserLocked) return
        const latest = pendingTranscriptText
        if (!latest) return

        const doc = applyNotesSectionCap(hydrateVerseQuotesSync(formatTranscriptAsTextbookNote(latest, { existingTitle: lockedSessionTitle })))
        const wordCount = doc.sourceWords
        if (wordCount < 8) return

        if (doc.title && doc.title !== "Sermon Study Notes" && !lockedSessionTitle) {
            lockedSessionTitle = doc.title
        }

        lastLocalNoteWords = wordCount
        lastLocalNoteAt = Date.now()
        summaryNote.set(doc)
        aiRealtimeClient.publish("ai_notes", doc)

        // Never wake local_llama (llama-server.exe GGUF on CPU) mid-preaching unless realtimeLlmDetection is explicitly enabled —
        // deterministic textbook notes already update in <5ms at 0% CPU, preventing 4-core CPU/RAM starvation during live STT!
        const llm = getLLMManager()
        const curAi = get(ai)
        const isLiveListening = get(aiSttStatus)?.state === "listening"
        const isLocalBrain = (curAi?.llm?.provider || "local_llama") === "local_llama"
        const allowBackgroundLlm = Boolean(llm) && (!isLiveListening || !isLocalBrain || curAi?.realtimeLlmDetection === true)

        if ((!llm || !allowBackgroundLlm) && doc.points?.length) {
            extractedPointsSink?.(doc.points, doc.title)
        }
        if (doc.suggestedScriptures?.length) {
            thematicScripturesSink?.(doc.suggestedScriptures)
        }

        const now = Date.now()
        if (doc.sections.length > 0 && now - lastNoteLogAt > 20000) {
            lastNoteLogAt = now
            addAiActivityLog("info", "brain", `Summary notes updated (${doc.sections.length} section${doc.sections.length > 1 ? "s" : ""}, ${wordCount}w)`)
        }

        // Throttle background LLM polishing (>= 120 new words AND >= 35s cooldown)
        if (allowBackgroundLlm && llm && !llmInFlight && wordCount >= 35 && wordCount - lastLlmNoteWords >= 120 && now - lastLlmNoteAt >= 35_000) {
            llmInFlight = true
            const targetWords = wordCount
            lastLlmNoteAt = now
            void generateSummaryNote(latest, { instructions: pendingInstructions, existingNote: get(summaryNote) })
                .then((llmDoc) => {
                    if (liveUserLocked || !llmDoc?.sections?.length) return
                    lastLlmNoteWords = targetWords
                    if (llmDoc.title && llmDoc.title !== "Sermon Study Notes") {
                        lockedSessionTitle = llmDoc.title
                    }
                    summaryNote.set(llmDoc)
                    aiRealtimeClient.publish("ai_notes", llmDoc)
                    if (llmDoc.points?.length) {
                        extractedPointsSink?.(llmDoc.points, llmDoc.title)
                    }
                })
                .finally(() => {
                    llmInFlight = false
                })
        }
    }

    if (liveTimer) return
    // Pause frequent note DOM rebuilds while live STT is actively streaming (refresh every 6–8s instead of 1.2s)
    const isLiveListening = get(aiSttStatus)?.state === "listening"
    const minGapMs = isLiveListening
        ? lastLocalNoteWords > 400
            ? 8000
            : 6000
        : lastLocalNoteWords > 600
          ? 3200
          : 1200
    const elapsed = Date.now() - lastLocalNoteAt
    const delay = lastLocalNoteWords === 0 ? 800 : Math.max(800, minGapMs - elapsed)
    liveTimer = setTimeout(applyLocalUpdate, delay)
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const words = text.split(/\s+/).filter(Boolean)
    const lines: string[] = []
    let current = ""
    for (const word of words) {
        const next = current ? `${current} ${word}` : word
        if (ctx.measureText(next).width > maxWidth && current) {
            lines.push(current)
            current = word
        } else {
            current = next
        }
    }
    if (current) lines.push(current)
    return lines
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + w - r, y)
    ctx.quadraticCurveTo(x + w, y, x + w, y + r)
    ctx.lineTo(x + w, y + h - r)
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
    ctx.lineTo(x + r, y + h)
    ctx.quadraticCurveTo(x, y + h, x, y + h - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
}

export async function copyNoteCardAsImage(card: { heading: string; subheading?: string; paragraphs: string[]; scriptures?: string[] }): Promise<void> {
    const width = 960
    const padX = 56
    const padY = 52
    const innerWidth = width - padX * 2
    const scale = 2

    const measureCanvas = document.createElement("canvas")
    const mCtx = measureCanvas.getContext("2d")
    if (!mCtx) return

    mCtx.font = "700 32px 'Segoe UI', system-ui, sans-serif"
    const headingLines = wrapLines(mCtx, card.heading, innerWidth)

    mCtx.font = "600 20px 'Segoe UI', system-ui, sans-serif"
    const subLines = card.subheading ? wrapLines(mCtx, card.subheading, innerWidth) : []

    mCtx.font = "400 21px 'Segoe UI', system-ui, sans-serif"
    const paraBlocks = card.paragraphs.map((p) => wrapLines(mCtx, p, innerWidth))

    let height = padY + headingLines.length * 40 + 16
    if (subLines.length) height += subLines.length * 28 + 14
    for (const lines of paraBlocks) height += lines.length * 32 + 16
    if (card.scriptures?.length) height += 44
    height += 48 + padY

    const canvas = document.createElement("canvas")
    canvas.width = width * scale
    canvas.height = height * scale
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    ctx.scale(scale, scale)

    // Clean dark editorial background
    const bgGrad = ctx.createLinearGradient(0, 0, width, height)
    bgGrad.addColorStop(0, "#121722")
    bgGrad.addColorStop(1, "#0b0f17")
    ctx.fillStyle = bgGrad
    ctx.fillRect(0, 0, width, height)

    // Subtle card border
    ctx.strokeStyle = "rgba(255, 255, 255, 0.1)"
    ctx.lineWidth = 1.5
    drawRoundedRect(ctx, 18, 18, width - 36, height - 36, 18)
    ctx.stroke()

    let y = padY + 26

    // Accent bar
    ctx.fillStyle = "#f0008c"
    drawRoundedRect(ctx, padX, padY - 4, 48, 4, 2)
    ctx.fill()

    // Heading
    ctx.fillStyle = "#ffffff"
    ctx.font = "700 32px 'Segoe UI', system-ui, sans-serif"
    for (const line of headingLines) {
        ctx.fillText(line, padX, y)
        y += 40
    }

    // Subheading
    if (subLines.length) {
        y += 4
        ctx.fillStyle = "#7dd3fc"
        ctx.font = "600 20px 'Segoe UI', system-ui, sans-serif"
        for (const line of subLines) {
            ctx.fillText(line, padX, y)
            y += 28
        }
    }

    y += 12

    // Paragraphs
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)"
    ctx.font = "400 21px 'Segoe UI', system-ui, sans-serif"
    for (const lines of paraBlocks) {
        for (const line of lines) {
            ctx.fillText(line, padX, y)
            y += 32
        }
        y += 16
    }

    // Scriptures footer line
    if (card.scriptures?.length) {
        ctx.fillStyle = "#7ee787"
        ctx.font = "600 17px 'Segoe UI', system-ui, sans-serif"
        ctx.fillText(`Scriptures: ${card.scriptures.join("  •  ")}`, padX, y + 6)
        y += 40
    }

    ctx.fillStyle = "rgba(255, 255, 255, 0.35)"
    ctx.font = "500 14px 'Segoe UI', system-ui, sans-serif"
    ctx.fillText("FreeShow Smart Summary Notes", padX, height - padY + 10)

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
    if (!blob) return

    try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
        newToast("Note image copied to clipboard")
    } catch {
        // Fallback download if clipboard image write is restricted
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `${card.heading.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "note"}.png`
        a.click()
        URL.revokeObjectURL(url)
        newToast("Downloaded note image")
    }
}

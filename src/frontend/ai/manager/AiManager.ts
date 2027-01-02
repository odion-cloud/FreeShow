import { get, type Unsubscriber } from "svelte/store"
import { uid } from "uid"
import { Main } from "../../../types/IPC/Main"
import type { AiSuggestion, MatchResult } from "../../../types/ai/Ai"
import type { ConfidenceLevels } from "../../../types/ai/AiSettings"
import { requestMain } from "../../IPC/main"
import { startScripture } from "../../components/actions/apiHelper"
import { keysToID } from "../../components/helpers/array"
import { getMediaStyle } from "../../components/helpers/media"
import { getFirstActiveOutput, setOutput } from "../../components/helpers/output"
import { OutputHelper } from "../../components/helpers/OutputHelper"
import { clearSlide } from "../../components/output/clear"
import { setActiveScripture } from "../../converters/bible"
import { addAiActivityLog, ai, aiCanRevertAutoPlay, aiLastProjectedRef, aiScene, aiSmartAction, aiSuggestions, drawerTabsData, media, outputs, scriptures, scriptureSettings, sttTranscript, styles, templates } from "../../stores"
import { TemplateHelper } from "../../utils/templates"
import { tryBrainScriptureRepair } from "../llm/brainAssistant"
import { getLLMManager } from "../llm/llmManager"
import { POINT_POLISHER_PROMPT, POINT_POLISHER_SCHEMA } from "../llm/prompts"
import { POINT_BANTER_RE, polishSermonPointEntries, repairSermonAsrText } from "../notes/noteFormatter"
import { setSummaryPointsSink, setThematicScripturesSink } from "../notes/summaryNotes"
import { ChatAction } from "./ChatAction"
import { SuperSmartOperator } from "../operator/SuperSmartOperator"
import { BibleCacheManager } from "../scripture/BibleCacheManager"
import { getCrossReferences } from "../scripture/bibleCrossRefs"
import { detectBibleVersion, detectBibleVersionSync } from "../scripture/BibleVersionDetector"
import { disambiguateReferenceCollision } from "../scripture/collisionResolver"
import { evaluateAutoPlayPolicy, extractSpeculativeBookChapterHint, FastScriptureEngine, splitRangeForInitialDisplay, type FastScriptureDecision } from "../scripture/FastScriptureEngine"
import { extractScriptureCitations } from "../scripture/phoneticCorrector"
import { isReferenceWithin } from "../scripture/references"
import { aiRealtimeClient } from "../realtimeSocket"
import { SttTelemetry } from "../stt/sttTelemetry"

interface MatchPlayOptions {
    isContextual?: boolean
    bypassCooldown?: boolean
    utteranceId?: string
}

export class AiManager {
    private static lastAsrConfidence: number | undefined
    private static lastMatch: number = 0
    private static MAX_LLM_REQUEST_AFTER_MATCH = 5000
    private static SAME_REF_COOLDOWN_MS = 15000
    private static latestSearchId: number = 0
    private static contentSearchInFlight = false
    private static pendingContentChunk: { chunkWithOverlap: string; newWordsCount: number; confidence?: number; skipDirect?: boolean } | null = null
    private static lastQueuedLogAt = new Map<string, number>()
    private static fastEngine = new FastScriptureEngine()
    private static referenceHistory: string[] = []
    private static syncedPointKeys = new Set<string>()
    private static syncedThematicRefs = new Set<string>()
    private static sessionSyncedPoints: Array<{ text: string; scriptures?: string[] }> = []
    private static recentAutoRefs = new Map<string, number>()
    private static previousSlideSnapshot: any = null
    private static readonly SCRIPTURE_CONTEXT_TTL_MS = 180_000
    private static activeScriptureContext: { ref: string; updatedAt: number } | null = null
    private static lastFastVersionKey = ""
    private static readonly FAST_VERSION_CUE_RE = /\b(?:version|translation|edition|bible|switch\s+to|change\s+to|give\s+(?:me|us)|show\s+(?:me|us)|use\s+(?:the\s+)?|read\s+(?:from|in))\b/i

    private static getActiveScriptureContext(): string | null {
        if (!this.activeScriptureContext) return null
        if (Date.now() - this.activeScriptureContext.updatedAt > this.SCRIPTURE_CONTEXT_TTL_MS) {
            this.activeScriptureContext = null
            return null
        }
        return this.activeScriptureContext.ref
    }

    private static resolveActiveBible(): { selectedBibleId: string; activeBibleId: string; isApi: boolean } | null {
        const selectedBibleId = get(ai).bibleId || get(drawerTabsData)?.scripture?.activeSubTab || this.getLocalScriptureIds()[0]
        if (!selectedBibleId) return null

        let activeBibleId = selectedBibleId
        let scriptureData = get(scriptures)[activeBibleId]
        if (scriptureData?.collection?.versions?.length) {
            activeBibleId = scriptureData.collection.versions[0]
            scriptureData = get(scriptures)[activeBibleId]
        }
        if (!scriptureData || scriptureData.collection) return null
        return { selectedBibleId, activeBibleId, isApi: Boolean(scriptureData.api) }
    }

    /**
     * Phase 1A Zero-Debounce Synchronous Fast-Path:
     * Executes explicit citations & clause-anchored commands directly on every partial/final chunk (<2ms)
     * without waiting for TF-IDF scans or cancelling in-flight fast detections.
     */
    static processFastPath(input: { rawText: string; utteranceId: string; isFinal: boolean; confidence?: number; emittedAt?: number; partialRecvAt?: number }) {
        if (input.confidence !== undefined) this.lastAsrConfidence = input.confidence
        this.triggerBackgroundPreload()

        const scene = get(aiScene)
        const allowScriptureInPrayer = get(ai)?.allowScriptureDuringPrayer !== false && get(ai)?.stt?.allowScriptureDuringPrayer !== false

        // Super Smart local zero-model reflex operator (<5ms, 100% free/offline — handles shows, lyrics, slides, tabs, clear, notes)
        if (SuperSmartOperator.isEnabled()) {
            const finalizedTail = (get(sttTranscript).finalized || "").split(/[.!?]+/).filter((s) => s.trim().length > 5).pop()?.trim() || ""
            if (SuperSmartOperator.handleTranscript(input.rawText, input.isFinal, finalizedTail)) {
                return
            }
        }

        if (scene === "worship") {
            this.activeScriptureContext = null
            return
        }
        if (scene === "prayer" && !allowScriptureInPrayer) return

        SttTelemetry.recordPartialReceived(input.utteranceId, {
            emittedAt: input.emittedAt,
            partialRecvAt: input.partialRecvAt,
            isFinal: input.isFinal
        })

        const targetBible = this.resolveActiveBible()
        if (!targetBible) return

        // Fast Voice Translation Switch ("give me NIV", "switch to ESV", "use King James")
        if (this.FAST_VERSION_CUE_RE.test(input.rawText)) {
            const verMatch = detectBibleVersionSync(input.rawText)
            if (verMatch?.scriptureTranslation) {
                const vKey = `${input.utteranceId}::${verMatch.scriptureTranslation}`
                if (vKey !== this.lastFastVersionKey) {
                    this.lastFastVersionKey = vKey
                    this.triggerMatchAction(verMatch, input.utteranceId)
                    addAiActivityLog("info", "scripture", `Switched Bible version -> ${verMatch.content}`)
                }
                return
            }
        }

        if (targetBible.isApi) {
            const t0 = performance.now()
            const refs = extractScriptureCitations(input.rawText)
            const ref = refs[refs.length - 1]
            SttTelemetry.recordDetection(input.utteranceId, {
                trackerStartAt: t0,
                trackerDoneAt: performance.now(),
                matchedRef: ref,
                matchedKind: ref ? "explicit_ref" : undefined
            })
            if (ref) {
                this.newMatch(
                    { type: "scripture", content: ref, confidence: 96, scriptureTranslation: targetBible.selectedBibleId },
                    { utteranceId: input.utteranceId }
                )
                this.lastMatch = Date.now()
            }
            return
        }

        const detector = BibleCacheManager.getLoadedDetector(targetBible.activeBibleId)
        const cacheData = BibleCacheManager.getRawCache(targetBible.activeBibleId)
        if (!detector || !cacheData) {
            void BibleCacheManager.getCache(targetBible.activeBibleId)
            return
        }

        const t0 = performance.now()
        // Speculative book+chapter warm-up while the pastor is still mid-sentence ("Turn to Matthew chapter...")
        const specHint = extractSpeculativeBookChapterHint(input.rawText, cacheData)
        if (specHint) {
            BibleCacheManager.prewarmBookChapter(targetBible.activeBibleId, specHint.book, specHint.chapter)
        }

        const scriptureContext = this.getActiveScriptureContext() || (AiManager.liveContent || null)
        let immediateDecision: FastScriptureDecision | null = null
        this.fastEngine.process({
            rawText: input.rawText,
            utteranceId: input.utteranceId,
            isFinal: input.isFinal,
            currentlyOutputted: scriptureContext,
            detector,
            cacheData,
            referenceHistory: this.referenceHistory,
            customCommands: get(ai).customVoiceCommands,
            onIncompleteQueueOnly: (queuedRef) => {
                // Paused book callout ("Turn to Acts" + 15s silence): surface in Queue ONLY, never slam 1:1 live!
                this.addQueueOnlySuggestion({ type: "scripture", content: queuedRef, confidence: 82, scriptureTranslation: targetBible.selectedBibleId })
            },
            settleMs: 320,
            onCommit: (decision) => {
                if (decision.kind === "custom_command" && decision.customAction) {
                    immediateDecision = decision
                    this.executeCustomVoiceAction(decision.customAction, targetBible.selectedBibleId, input.rawText)
                    return
                }
                const resolved = disambiguateReferenceCollision({
                    match: decision.match,
                    rawText: input.rawText,
                    cacheData,
                    asrConfidence: input.confidence ?? this.lastAsrConfidence
                })
                immediateDecision = { ...decision, match: resolved.match }
                const committedMatch: MatchResult = {
                    ...resolved.match,
                    scriptureTranslation: targetBible.selectedBibleId,
                    ...(resolved.alternatives?.length ? { alternatives: resolved.alternatives } : {})
                }
                this.newMatch(committedMatch, {
                    isContextual: decision.isContextual,
                    bypassCooldown: decision.bypassCooldown,
                    utteranceId: decision.utteranceId
                })
                this.lastMatch = Date.now()
            }
        })

        // Predictive Live Reading-Follower: combine trailing finalized words + live rawText so split chunks advance v->v+1 immediately
        if (!immediateDecision && scriptureContext && input.rawText.trim().length >= 8) {
            const finalizedTail = (get(sttTranscript).finalized || "").split(/\s+/).filter(Boolean).slice(-16).join(" ")
            const followerWindow = finalizedTail ? `${finalizedTail} ${input.rawText}`.trim() : input.rawText
            const nextVerseFollow = BibleCacheManager.matchUpcomingVerseByWords(targetBible.activeBibleId, scriptureContext, followerWindow)
            if (nextVerseFollow) {
                immediateDecision = {
                    match: {
                        type: "scripture",
                        content: nextVerseFollow.ref,
                        confidence: nextVerseFollow.confidence,
                        scriptureMatchType: "content",
                        scriptureTranslation: targetBible.selectedBibleId
                    },
                    kind: "next_verse",
                    isContextual: true,
                    bypassCooldown: true,
                    utteranceId: input.utteranceId,
                    rawText: input.rawText,
                    refNormalizedText: input.rawText,
                    settledByTimer: false
                }
                this.newMatch(immediateDecision.match, {
                    isContextual: true,
                    bypassCooldown: true,
                    utteranceId: input.utteranceId
                })
                this.lastMatch = Date.now()
            }
        }

        const tDone = performance.now()
        SttTelemetry.recordDetection(input.utteranceId, {
            trackerStartAt: t0,
            trackerDoneAt: tDone,
            matchedRef: immediateDecision?.match.content,
            matchedKind: immediateDecision?.kind,
            settleMs: immediateDecision ? 0 : 115
        })
    }

    /**
     * Handles real-time scripture detections pushed straight from native Rust `freeshow-smart` SSE.
     * Explicit/BM25 Rust matches present immediately without waiting for secondary TS scans.
     */
    static handleRustScripture(ev: { reference: string; confidence: number; kind?: string; autoPresent?: boolean }) {
        if (!ev?.reference || !get(ai)?.enabled) return
        const targetBible = this.resolveActiveBible()
        if (!targetBible) return
        const isContextual =
            ev.kind === "goto_verse" || ev.kind === "goto_chapter" || ev.kind === "next_verse" || ev.kind === "prev_verse"
        // Guard against stale Rust active_book hijacking a newer book already displayed by TS FastScriptureEngine
        if (isContextual) {
            const activeCtx = this.getActiveScriptureContext() || AiManager.liveContent
            const activeBook = activeCtx?.trim().match(/^(.+?)\s+\d+:\d+/)?.[1]?.toLowerCase()
            const rustBook = ev.reference.trim().match(/^(.+?)\s+\d+:\d+/)?.[1]?.toLowerCase()
            if (activeBook && rustBook && activeBook !== rustBook) return
        }
        const conf =
            ev.kind === "explicit_ref" || ev.kind === "single_chapter_ref" || isContextual
                ? Math.max(96, Number(ev.confidence || 96))
                : Number(ev.confidence || 80)
        this.newMatch(
            {
                type: "scripture",
                content: ev.reference,
                confidence: conf,
                scriptureTranslation: targetBible.selectedBibleId,
                ...(ev.kind === "quote_match" ? { scriptureMatchType: "content" as const } : {})
            },
            { isContextual, bypassCooldown: isContextual }
        )
        this.lastMatch = Date.now()
    }

    static revertLastAutoPlay(): boolean {
        if (!get(aiCanRevertAutoPlay) && !this.previousSlideSnapshot && !this.liveContent) return false

        const prevSlide = this.previousSlideSnapshot ? JSON.parse(JSON.stringify(this.previousSlideSnapshot)) : null
        this.outputUpdate("")
        this.activeScriptureContext = null
        this.previousSlideSnapshot = null
        aiCanRevertAutoPlay.set(false)
        aiLastProjectedRef.set("")
        setOutput("slide", prevSlide)
        addAiActivityLog("info", "scripture", "Reverted last AI projection (Alt+Z)")
        return true
    }

    static async processSTTChunk(chunk: { chunkWithOverlap: string; newWordsCount: number; confidence?: number; skipDirect?: boolean }) {
        if (chunk.confidence !== undefined) this.lastAsrConfidence = chunk.confidence
        this.triggerBackgroundPreload()

        const scene = get(aiScene)
        const allowScriptureInPrayer = get(ai)?.allowScriptureDuringPrayer !== false && get(ai)?.stt?.allowScriptureDuringPrayer !== false
        if (scene === "worship") {
            this.activeScriptureContext = null
            return
        }
        if (scene === "prayer" && !allowScriptureInPrayer) return

        // Coalesce overlapping content searches instead of aborting in-flight Bible TF-IDF scans mid-way
        if (this.contentSearchInFlight) {
            this.pendingContentChunk = chunk
            return
        }

        this.contentSearchInFlight = true
        let nextChunk: typeof chunk | null = chunk
        try {
            while (nextChunk) {
                const current = nextChunk
                this.pendingContentChunk = null
                const searchId = ++this.latestSearchId
                const isCancelled = () => searchId !== this.latestSearchId

                const stringMatch = await this.stringDetection(current.chunkWithOverlap, isCancelled, scene === "prayer")
                if (stringMatch) {
                    this.newMatch(stringMatch)
                    this.lastMatch = Date.now()
                } else {
                    const aiCfg = get(ai)
                    const llmManager = getLLMManager()
                    const isLocalBrain = (aiCfg?.llm?.provider || "none") === "local_llama"
                    const allowAsyncBrain = Boolean(llmManager) && (!isLocalBrain || aiCfg?.realtimeLlmDetection === true)
                    const allowRepair = aiCfg?.brainScriptureRepair !== false && allowAsyncBrain

                    if (allowRepair && (!this.lastMatch || Date.now() - this.lastMatch >= 3000)) {
                        const activeCtx = this.getActiveScriptureContext() || AiManager.liveContent || null
                        const latestSnippet = current.chunkWithOverlap.slice(-260)
                        void tryBrainScriptureRepair(latestSnippet, activeCtx).then((repaired) => {
                            if (!repaired?.reference) return
                            const targetBible = this.resolveActiveBible()
                            if (!targetBible) return
                            if (!targetBible.isApi) {
                                const verified = BibleCacheManager.getVerseText(targetBible.activeBibleId, repaired.reference)
                                if (!verified) return
                            }
                            this.newMatch({
                                type: "scripture",
                                content: repaired.reference,
                                confidence: repaired.confidence,
                                scriptureTranslation: targetBible.selectedBibleId
                            })
                            this.lastMatch = Date.now()
                        })
                    } else if (aiCfg?.realtimeLlmDetection === true && llmManager && (!this.lastMatch || Date.now() - this.lastMatch >= this.MAX_LLM_REQUEST_AFTER_MATCH)) {
                        const llmMatch = await llmManager.detectMatch({ ...current, currentlyOutputted: AiManager.liveContent || "" })
                        if (llmMatch) {
                            this.newMatch(llmMatch)
                            this.lastMatch = Date.now()
                        }
                    }
                }
                nextChunk = this.pendingContentChunk
            }
        } finally {
            this.contentSearchInFlight = false
        }
    }

    private static async stringDetection(textChunk: string, isCancelled?: () => boolean, explicitCitationsOnly = false) {
        const scriptureMatch = await this.globalBibleDetection(textChunk, isCancelled)
        if (scriptureMatch) {
            if (explicitCitationsOnly && scriptureMatch.scriptureMatchType === "content") return null
            return scriptureMatch
        }

        if (explicitCitationsOnly) return null

        const scriptureVersionMatch = await detectBibleVersion(textChunk, isCancelled)
        if (scriptureVersionMatch) return scriptureVersionMatch

        if (get(ai).detectPoints !== false) {
            const localPoint = this.detectLocalSermonPoint(textChunk)
            if (localPoint) return localPoint
        }

        return null
    }

    private static lastLocalPointAt = 0
    private static readonly POINT_CUE_RE = /\b(first point|second point|third point|next point|point (?:number )?(?:one|two|three|four|five|\d+)|write this down|remember this|hear me carefully|key takeaway|the truth is|don't forget)\b/i
    private static readonly FILLER_START_RE = /^(so|now|and|but|well|okay|alright|you know|let's pray|turn (?:with me )?to|open your bible)\b/i

    private static detectLocalSermonPoint(textChunk: string): MatchResult | null {
        const now = Date.now()
        if (now - this.lastLocalPointAt < 18000) return null

        const sentences = textChunk.match(/[^.!?]+[.!?]/g)
        if (!sentences?.length) return null

        for (let i = sentences.length - 1; i >= 0; i--) {
            const rawSentence = sentences[i].replace(/\s+/g, " ").trim()
            const repaired = repairSermonAsrText(rawSentence)
            if (!repaired || POINT_BANTER_RE.test(repaired)) continue
            const sentence = repaired.charAt(0).toUpperCase() + repaired.slice(1)
            const words = sentence.split(/\s+/)
            if (words.length < 7 || words.length > 26) continue

            const hasCue = this.POINT_CUE_RE.test(sentence)
            if (!hasCue && (words.length < 9 || this.FILLER_START_RE.test(sentence))) continue
            if (!hasCue && !/[.!]$/.test(sentence)) continue

            // Require cue or concise high-signal statement on newer portion
            if (hasCue) {
                this.lastLocalPointAt = now
                return {
                    type: "quote",
                    content: sentence,
                    confidence: 84
                }
            }
        }
        return null
    }

    private static isPreloadStarted: boolean = false
    static triggerBackgroundPreload() {
        if (this.isPreloadStarted) return
        this.isPreloadStarted = true

        // Only preload the single active Bible (not every installed Bible — prevents 500+ MB renderer RAM bloat!)
        const active = this.resolveActiveBible()
        if (active && !active.isApi) {
            BibleCacheManager.preloadAllInBackground([active.activeBibleId])
        } else {
            const firstLocal = this.getLocalScriptureIds()[0]
            if (firstLocal) BibleCacheManager.preloadAllInBackground([firstLocal])
        }
    }

    private static getLocalScriptureIds() {
        return keysToID(get(scriptures))
            .filter((a) => !a.api && !a.collection)
            .map((a) => a.id)
    }

    private static async globalBibleDetection(textChunk: string, isCancelled?: () => boolean) {
        const selectedBibleId = get(ai).bibleId || get(drawerTabsData)?.scripture?.activeSubTab || this.getLocalScriptureIds()[0]
        if (!selectedBibleId) return null

        let activeBibleId = selectedBibleId
        let scriptureData = get(scriptures)[activeBibleId]
        // if it's a collection, use the first version for detection while preserving selectedBibleId for display
        if (scriptureData?.collection?.versions?.length) {
            activeBibleId = scriptureData.collection.versions[0]
            scriptureData = get(scriptures)[activeBibleId]
        }
        if (!scriptureData || scriptureData.collection) return null

        if (scriptureData.api) {
            const refs = extractScriptureCitations(textChunk)
            const ref = refs[refs.length - 1]
            if (!ref) return null
            return {
                type: "scripture" as const,
                content: ref,
                confidence: 92,
                scriptureTranslation: selectedBibleId
            }
        }

        const match = await this.bibleDetection(activeBibleId, textChunk, isCancelled)
        if (match) return match

        // Phase 3 off-UI-thread SQLite FTS5 BM25 + RRF semantic paraphrase fallback
        if (!isCancelled?.() && textChunk.trim().length >= 18) {
            try {
                const ctx = (this.getActiveScriptureContext() || AiManager.liveContent || "").match(/^(.+?)\s+(\d+):\d+/)
                const hits = await requestMain(
                    Main.AI_BIBLE_SEARCH,
                    {
                        bibleId: activeBibleId,
                        query: textChunk,
                        contextBook: ctx?.[1],
                        contextChapter: ctx?.[2] ? Number(ctx[2]) : undefined,
                        limit: 3
                    },
                    undefined,
                    1500
                )
                const top = hits?.[0]
                if (top && top.confidence >= 78 && top.ref.toLowerCase() !== (AiManager.liveContent || "").toLowerCase()) {
                    return {
                        type: "scripture" as const,
                        content: top.ref,
                        confidence: top.confidence,
                        scriptureMatchType: "content" as const,
                        scriptureTranslation: selectedBibleId
                    }
                }
            } catch {}
        }

        return null
    }

    private static addQueueOnlySuggestion(match: MatchResult) {
        if (!match.content || AiManager.liveContent?.toLowerCase() === match.content.toLowerCase()) return
        if (this.alreadySuggested(match)) return
        const targetBibleId = match.scriptureTranslation || get(ai).bibleId || ""
        const trigger = () => this.triggerMatchAction({ ...match, scriptureTranslation: targetBibleId || undefined })
        this.addSuggestion({
            id: uid(5),
            action: "present",
            content: match.content,
            timestamp: Date.now(),
            confidence: match.confidence,
            trigger
        })
        addAiActivityLog("info", "scripture", `Queued reference (${match.confidence}%): ${match.content}`)
    }

    private static executeCustomVoiceAction(
        customAction: { action: import("../../../types/ai/AiSettings").CustomVoiceAction; targetBibleId?: string },
        selectedBibleId: string,
        rawText: string
    ) {
        if (customAction.action === "next_slide") {
            OutputHelper.advanceOutputs("next")
            addAiActivityLog("info", "scripture", "Voice cmd: Next slide")
        } else if (customAction.action === "prev_slide") {
            OutputHelper.advanceOutputs("previous")
            addAiActivityLog("info", "scripture", "Voice cmd: Previous slide")
        } else if (customAction.action === "clear_scripture") {
            clearSlide()
            this.outputUpdate("")
            this.activeScriptureContext = null
            addAiActivityLog("info", "scripture", "Voice cmd: Cleared slide")
        } else if (customAction.action === "switch_translation") {
            const target = customAction.targetBibleId || detectBibleVersionSync(rawText)?.scriptureTranslation
            if (target && target !== selectedBibleId) {
                const name = get(scriptures)?.[target]?.customName || get(scriptures)?.[target]?.name || target
                this.triggerMatchAction({ type: "scripture_version", content: name, confidence: 98, scriptureTranslation: target, scriptureIsNewTranslation: true })
                addAiActivityLog("info", "scripture", `Voice cmd: Switched version -> ${name}`)
            }
        }
    }

    private static async bibleDetection(id: string, textChunk: string, isCancelled?: () => boolean) {
        const bibleCache = await BibleCacheManager.getCache(id)
        if (!bibleCache || isCancelled?.()) return null

        const scriptureContext = this.getActiveScriptureContext() || AiManager.liveContent
        const match = await bibleCache.search(textChunk, scriptureContext, isCancelled)
        if (!match) return null

        match.scriptureTranslation = id
        return match
    }

    /////

    static newMatch(match: MatchResult, opts: MatchPlayOptions = {}) {
        if (match.type === "empty" || !match.content) return

        // When a range like "John 5:1-2" is matched, display ONLY the first verse ("John 5:1")
        // so verses are never compressed together on a single slide (nextSlides preload automatically).
        const normalizedMatch: MatchResult =
            match.type === "scripture"
                ? { ...match, content: splitRangeForInitialDisplay(match.content).displayRef }
                : match

        if (normalizedMatch.type === "scripture" && AiManager.liveContent === normalizedMatch.content) return

        if (normalizedMatch.type !== "scripture" && normalizedMatch.type !== "scripture_version" && normalizedMatch.type !== "quote" && normalizedMatch.type !== "announcement") return
        if ((normalizedMatch.type === "quote" || normalizedMatch.type === "announcement") && get(ai).detectPoints === false) return

        let suggestionDraft: any = {
            id: uid(5),
            timestamp: Date.now(),
            content: normalizedMatch.content,
            confidence: normalizedMatch.confidence
        }
        if (normalizedMatch.scriptureIsNewTranslation) suggestionDraft.scriptureTranslation = normalizedMatch.scriptureTranslation
        if (normalizedMatch.alternatives?.length) suggestionDraft.alternatives = normalizedMatch.alternatives

        const trigger = () => this.triggerMatchAction(normalizedMatch, opts.utteranceId)

        if (normalizedMatch.type === "scripture") {
            this.pruneSupersededChapterStubs(normalizedMatch.content)
        }

        if (this.shouldAutoPlay(normalizedMatch, opts)) {
            const suggestion = { ...suggestionDraft, action: "presented" }
            this.addSuggestion(suggestion)

            console.info(`Auto-playing ${normalizedMatch.type}:`, normalizedMatch.content)
            trigger()
            return
        }

        if (normalizedMatch.type === "scripture") {
            const targetBibleId = normalizedMatch.scriptureTranslation || get(ai).bibleId || ""
            const refKey = `${targetBibleId}::${normalizedMatch.content.toLowerCase()}`
            const lastProjectedAt = this.recentAutoRefs.get(refKey) || 0
            // Do not re-queue a verse that was just auto-presented (or is already queued) from lingering transcript tails
            if (!opts.bypassCooldown && lastProjectedAt > 0 && Date.now() - lastProjectedAt < this.SAME_REF_COOLDOWN_MS) return
            if (this.alreadySuggested(normalizedMatch)) return
        }

        if (normalizedMatch.type === "scripture_version") {
            const suggestion = { ...suggestionDraft, action: "open_scripture", trigger }
            this.addSuggestion(suggestion)
            return
        }

        const actionLabel = normalizedMatch.type === "quote" || normalizedMatch.type === "announcement" ? "present_point" : "present"
        const suggestion = { ...suggestionDraft, action: actionLabel, trigger }
        this.addSuggestion(suggestion)
        const logKey = `${actionLabel}:${normalizedMatch.content.toLowerCase()}`
        const now = Date.now()
        if (now - (this.lastQueuedLogAt.get(logKey) || 0) > 12000) {
            this.lastQueuedLogAt.set(logKey, now)
            addAiActivityLog(
                "info",
                normalizedMatch.type === "scripture" ? "scripture" : "brain",
                `Queued (${normalizedMatch.confidence}%): ${normalizedMatch.content}`
            )
        }

        if (actionLabel === "present_point" && get(ai)?.autoSavePointsToShow !== false) {
            const clean = normalizedMatch.content.trim()
            if (clean && !this.syncedPointKeys.has(clean.toLowerCase())) {
                const refs = extractScriptureCitations(clean)
                this.syncedPointKeys.add(clean.toLowerCase())
                this.sessionSyncedPoints.push({ text: clean, scriptures: refs.length ? refs : undefined })
                try {
                    ChatAction.upsertLiveSermonPointsShow("Sermon Study Notes", this.sessionSyncedPoints)
                } catch {}
            }
        }
    }

    private static pruneSupersededChapterStubs(ref: string) {
        const m = ref.trim().match(/^(.+?)\s+(\d+):(\d+)(?:-(\d+))?$/)
        if (!m) return
        const bookPrefix = m[1].trim().toLowerCase() + " "
        const verseNum = Number(m[3])
        if (verseNum === 1) return

        const cutoff = Date.now() - 12000
        aiSuggestions.update((list) =>
            list.filter((item) => {
                if (item.action !== "present" || (item.timestamp || 0) < cutoff) return true
                const lower = item.content.toLowerCase()
                if (!lower.startsWith(bookPrefix)) return true
                return !/:1$/.test(lower)
            })
        )
    }

    private static alreadySuggested(match: MatchResult): boolean {
        // get suggested, but remove any suggestions that have lower confidence than the current match
        const suggested = get(aiSuggestions)
            .filter((a) => a.content !== match.content || a.confidence >= match.confidence)
            .filter((a) => !isReferenceWithin(match.content, a.content))
            .map((item) => item.content)

        return suggested.includes(match.content)
    }

    private static shouldAutoPlay(match: MatchResult, opts: MatchPlayOptions = {}): boolean {
        if (match.scriptureMatchType !== "content" && !opts.bypassCooldown && match.confidence < 85 && this.alreadySuggested(match)) return false
        const targetBibleId = match.scriptureTranslation || get(ai).bibleId || ""
        const autoPlay = evaluateAutoPlayPolicy(match, get(ai).scripture, opts, this.recentAutoRefs, targetBibleId, this.SAME_REF_COOLDOWN_MS)
        if (autoPlay) this.listenToOutput()
        return autoPlay
    }

    private static getConfidenceScore(confidence: ConfidenceLevels): number {
        if (confidence === "highest") return 95
        if (confidence === "high") return 75
        if (confidence === "medium") return 50
        return 100
    }

    static liveContent: string = ""
    private static triggerMatchAction(match: MatchResult, utteranceId?: string) {
        const superSmartOn = SuperSmartOperator.isEnabled()
        const actionStart = performance.now()
        if (match.type === "scripture_version") {
            if (match.scriptureTranslation) {
                ai.update((a) => ({ ...a, bibleId: match.scriptureTranslation }))
                setActiveScripture(match.scriptureTranslation)
                const activeRef = this.getActiveScriptureContext() || this.liveContent
                if (activeRef) {
                    startScripture({ reference: activeRef, id: match.scriptureTranslation, ...(superSmartOn ? { navigate: true } : {}) })
                }
                if (superSmartOn) {
                    SuperSmartOperator.notifyAction({
                        kind: "version",
                        title: match.content,
                        detail: "Switched Bible translation",
                        targetZone: "scripture",
                        latencyMs: Math.max(1, Math.round(performance.now() - actionStart)),
                        status: "executed"
                    })
                }
            }
        } else if (match.type === "scripture") {
            const currentSlide = getFirstActiveOutput()?.out?.slide || null
            this.previousSlideSnapshot = currentSlide ? JSON.parse(JSON.stringify(currentSlide)) : null
            aiCanRevertAutoPlay.set(true)
            aiLastProjectedRef.set(match.content)

            const targetBibleId = match.scriptureTranslation || get(ai).bibleId || get(drawerTabsData)?.scripture?.activeSubTab
            const nowRefMs = Date.now()
            this.recentAutoRefs.set(`${targetBibleId || ""}::${match.content.toLowerCase()}`, nowRefMs)
            if (this.recentAutoRefs.size > 50) {
                for (const [k, ts] of this.recentAutoRefs) {
                    if (nowRefMs - ts > 300_000) this.recentAutoRefs.delete(k)
                }
            }
            if (this.lastQueuedLogAt.size > 50) {
                for (const [k, ts] of this.lastQueuedLogAt) {
                    if (nowRefMs - ts > 300_000) this.lastQueuedLogAt.delete(k)
                }
            }
            this.activeScriptureContext = { ref: match.content, updatedAt: Date.now() }
            if (this.referenceHistory[this.referenceHistory.length - 1] !== match.content) {
                this.referenceHistory = [...this.referenceHistory, match.content].slice(-20)
            }

            const navOpt = superSmartOn ? { navigate: true } : {}
            startScripture(targetBibleId ? { reference: match.content, id: targetBibleId, ...navOpt } : { reference: match.content, ...navOpt })
            this.outputUpdate(match.content)
            addAiActivityLog("info", "scripture", `Auto-presented: ${match.content}`)
            aiRealtimeClient.publish("ai_projection", { type: "scripture", content: match.content, bibleId: targetBibleId || "" })
            if (utteranceId) SttTelemetry.recordProjected(utteranceId, match.content)
            if (superSmartOn) {
                SuperSmartOperator.notifyAction({
                    kind: "scripture",
                    title: match.content,
                    detail: "Opened Scripture tab & projected",
                    targetZone: "scripture",
                    latencyMs: Math.max(1, Math.round(performance.now() - actionStart)),
                    status: "executed"
                })
            }
            const xrefs = getCrossReferences(match.content, 2)
            if (xrefs.length) {
                queueMicrotask(() => this.syncThematicScriptures(xrefs))
            }
        } else if (match.type === "quote" || match.type === "announcement") {
            const currentSlide = getFirstActiveOutput()?.out?.slide || null
            this.previousSlideSnapshot = currentSlide ? JSON.parse(JSON.stringify(currentSlide)) : null
            aiCanRevertAutoPlay.set(true)
            aiLastProjectedRef.set(match.content)

            this.presentSermonPoint(match.content, undefined)
            this.outputUpdate(match.content)
            addAiActivityLog("info", "brain", `Presented point: ${match.content.slice(0, 72)}`)
            aiRealtimeClient.publish("ai_projection", { type: match.type, content: match.content })
            if (superSmartOn) {
                SuperSmartOperator.notifyAction({
                    kind: "notes",
                    title: "Sermon Point",
                    detail: match.content.slice(0, 56),
                    targetZone: "notes",
                    latencyMs: Math.max(1, Math.round(performance.now() - actionStart)),
                    status: "executed"
                })
            }
        }
    }

    static async promoteSelectionToQueue(selectedText: string): Promise<number> {
        const rawLines = (selectedText || "")
            .split(/\r?\n+/)
            .map((l) => l.trim())
            .filter(Boolean)
        if (!rawLines.length) return 0

        let polished = polishSermonPointEntries(rawLines)
        const llm = getLLMManager()
        if (llm) {
            try {
                const res = await llm.request<{ items?: Array<{ polishedText?: string; scriptures?: string[] }> }>({
                    systemPrompt: POINT_POLISHER_PROMPT,
                    jsonSchema: POINT_POLISHER_SCHEMA,
                    prompt: JSON.stringify(rawLines)
                })
                if (Array.isArray(res?.items) && res.items.length === rawLines.length) {
                    polished = res.items.map((item, i) => ({
                        rawText: rawLines[i],
                        polishedText: (item.polishedText || polished[i].polishedText).trim(),
                        scriptures: Array.isArray(item.scriptures) && item.scriptures.length ? item.scriptures : polished[i].scriptures
                    }))
                }
            } catch (err) {
                console.warn("[AiManager] 5-Rule LLM polish fell back to deterministic formatter:", err)
            }
        }

        const now = Date.now()
        const newSuggestions: AiSuggestion[] = polished.map((item, idx) => ({
            id: uid(5),
            action: "present_point",
            content: item.polishedText,
            timestamp: now + idx,
            confidence: 95,
            scriptures: item.scriptures,
            trigger: () => this.presentSermonPoint(item.polishedText, item.scriptures)
        }))

        aiSuggestions.update((list) => [...newSuggestions.reverse(), ...list].slice(0, this.SUGGESTION_LIMIT))
        aiRealtimeClient.publish("ai_queue", get(aiSuggestions).map(({ trigger: _t, ...rest }) => rest))
        addAiActivityLog("info", "brain", `Promoted ${newSuggestions.length} sermon point${newSuggestions.length > 1 ? "s" : ""} to Queue`)
        return newSuggestions.length
    }

    static clearQueue() {
        this.pendingContentChunk = null
        this.latestSearchId++
        this.activeScriptureContext = null
        this.fastEngine.reset()
        this.syncedPointKeys.clear()
        this.syncedThematicRefs.clear()
        this.sessionSyncedPoints = []
        aiSmartAction.set(null)
        aiSuggestions.set([])
        aiRealtimeClient.publish("ai_queue", [])
    }

    static resetSessionPoints() {
        this.syncedPointKeys.clear()
        this.syncedThematicRefs.clear()
        this.sessionSyncedPoints = []
        ChatAction.resetLiveSermonShow()
    }

    private static pointsShareStemOrOverlap(a: string, b: string): boolean {
        const tokA = a.toLowerCase().replace(/[^\w\s]/g, "").split(/\s+/).filter(Boolean)
        const tokB = b.toLowerCase().replace(/[^\w\s]/g, "").split(/\s+/).filter(Boolean)
        if (!tokA.length || !tokB.length) return false
        const prefixLen = Math.min(5, tokA.length, tokB.length)
        if (prefixLen >= 4 && tokA.slice(0, prefixLen).every((w, i) => w === tokB[i])) return true
        const setA = new Set(tokA.filter((w) => w.length > 2))
        const setB = new Set(tokB.filter((w) => w.length > 2))
        if (!setA.size || !setB.size) return false
        let inter = 0
        for (const w of setA) if (setB.has(w)) inter++
        const minSize = Math.min(setA.size, setB.size)
        return inter / minSize >= 0.65
    }

    /**
     * Pushes verified sermon-theme & parable references cleanly into Detection Queue -> Scriptures
     * as one-click operator suggestions without hijacking live output.
     */
    static syncThematicScriptures(refs: string[]): number {
        if (!refs?.length) return 0
        const bibleInfo = this.resolveActiveBible()
        const bibleId = bibleInfo?.activeBibleId || ""
        const existingQueueRefs = new Set(
            get(aiSuggestions)
                .filter((s) => s.action === "present" || s.action === "presented")
                .map((s) => s.content.trim().toLowerCase())
        )
        const maxAgeMs = this.getSuggestionMaxAgeMs()
        const now = Date.now()
        const fresh: AiSuggestion[] = []

        for (let i = 0; i < refs.length; i++) {
            const rawRef = refs[i].trim()
            if (!rawRef) continue
            const lower = rawRef.toLowerCase()
            if (this.syncedThematicRefs.has(lower) || existingQueueRefs.has(lower) || this.liveContent?.toLowerCase() === lower) continue
            if (bibleId && !bibleInfo?.isApi && !BibleCacheManager.getVerseText(bibleId, rawRef)) continue

            this.syncedThematicRefs.add(lower)
            fresh.push({
                id: uid(5),
                action: "present",
                content: rawRef,
                timestamp: now + i,
                confidence: 76,
                trigger: () => this.triggerMatchAction({ type: "scripture", content: rawRef, confidence: 76, scriptureTranslation: bibleId || undefined })
            })
        }

        if (fresh.length) {
            aiSuggestions.update((list) => {
                const active = maxAgeMs > 0 ? list.filter((a) => now - a.timestamp < maxAgeMs) : [...list]
                return [...fresh.reverse(), ...active].slice(0, this.SUGGESTION_LIMIT)
            })
            aiRealtimeClient.publish("ai_queue", get(aiSuggestions).map(({ trigger: _t, ...rest }) => rest))
            addAiActivityLog("info", "scripture", `Suggested related scriptures: ${fresh.map((f) => f.content).join(", ")}`)
        }
        return fresh.length
    }

    /**
     * Pushes live Brain/formatter extracted sermon points into Detection Queue -> Points
     * and headlessly saves them to a dedicated "Sermon Notes" Show without stealing navigation.
     */
    static syncExtractedSermonPoints(points: Array<{ text: string; scriptures?: string[] }>, showTitle?: string): number {
        if (get(ai)?.detectPoints === false || !points?.length) return 0

        const existingQueuePoints = get(aiSuggestions)
            .filter((s) => s.action === "present_point")
            .map((s) => s.content.trim())

        const fresh: AiSuggestion[] = []
        const now = Date.now()
        for (let i = 0; i < points.length; i++) {
            const repaired = repairSermonAsrText((points[i]?.text || "").trim())
            if (!repaired || POINT_BANTER_RE.test(repaired)) continue
            const text = repaired.charAt(0).toUpperCase() + repaired.slice(1)
            const scriptures = (points[i]?.scriptures || []).filter(Boolean)
            if (text.length < 18 || text.split(/\s+/).length < 6) continue
            const key = text.toLowerCase()
            if (this.syncedPointKeys.has(key)) continue
            if (this.sessionSyncedPoints.some((p) => this.pointsShareStemOrOverlap(p.text, text))) continue
            if (existingQueuePoints.some((q) => this.pointsShareStemOrOverlap(q, text))) continue

            this.syncedPointKeys.add(key)
            this.sessionSyncedPoints.push({ text, scriptures: scriptures.length ? scriptures : undefined })
            fresh.push({
                id: uid(5),
                action: "present_point",
                content: text,
                timestamp: now + i,
                confidence: 92,
                scriptures: scriptures.length ? scriptures : undefined,
                trigger: () => this.presentSermonPoint(text, scriptures.length ? scriptures : undefined)
            })
        }

        if (fresh.length) {
            aiSuggestions.update((list) => [...fresh.reverse(), ...list].slice(0, this.SUGGESTION_LIMIT))
            aiRealtimeClient.publish(
                "ai_queue",
                get(aiSuggestions).map(({ trigger: _t, ...rest }) => rest)
            )
            addAiActivityLog("info", "brain", `Extracted ${fresh.length} teaching point${fresh.length > 1 ? "s" : ""} to Queue`)
        }

        if (get(ai)?.autoSavePointsToShow !== false && this.sessionSyncedPoints.length) {
            try {
                ChatAction.upsertLiveSermonPointsShow(showTitle || "Sermon Study Notes", this.sessionSyncedPoints)
            } catch (err) {
                console.warn("[AiManager] Could not sync Sermon Points show:", err)
            }
        }

        return fresh.length
    }

    static resolvePointTemplateId(): string {
        const aiCfg = get(ai)
        const raw = aiCfg?.pointTemplateId || ""
        if (!raw) return ""
        if (raw === "__same_as_scripture__") {
            const scId = aiCfg?.scriptureTemplateId || get(scriptureSettings)?.template || "scripture"
            return get(templates)[scId] ? scId : ""
        }
        return get(templates)[raw] ? raw : ""
    }

    static presentSermonPoint(text: string, pointScriptures?: string[]) {
        const clean = (text || "").trim()
        if (!clean) return

        const templateId = this.resolvePointTemplateId()
        if (templateId) {
            const _template = new TemplateHelper(templateId)
            const items = _template.createSlides(1, true)[0] || []
            const refLabel = (pointScriptures || []).filter(Boolean).join(" • ")

            const textItems = items.filter((item) => Array.isArray(item.lines) && item.lines.length > 0)
            let bodyItem = textItems.find((item) =>
                item.lines!.some((l) => l.text?.some((t) => /\{scripture_text/i.test(t.value || "")))
            )
            const refItem = textItems.find(
                (item) =>
                    item !== bodyItem &&
                    item.lines!.some((l) => l.text?.some((t) => /\{scripture_(?:reference|book|chapter|verses|version)/i.test(t.value || "")))
            )
            if (!bodyItem) {
                bodyItem = textItems.find((item) => item !== refItem) || textItems[0]
            }

            if (bodyItem?.lines?.length) {
                const sampleLine = bodyItem.lines[0]
                const sampleSpanStyle = sampleLine?.text?.[0]?.style || "font-size: 64px; font-weight: 700; color: #ffffff;"
                const align = sampleLine?.align || "text-align: center;"
                bodyItem.lines = [{ align, text: [{ value: clean, style: sampleSpanStyle }] }]

                // Strip any remaining unreplaced dynamic tokens in secondary boxes
                for (const item of textItems) {
                    if (item === bodyItem) continue
                    if (item === refItem) {
                        const refSpanStyle = item.lines?.[0]?.text?.[0]?.style || "font-size: 40px; color: #ffffff;"
                        const refAlign = item.lines?.[0]?.align || "text-align: center;"
                        item.lines = refLabel ? [{ align: refAlign, text: [{ value: refLabel, style: refSpanStyle }] }] : []
                    } else if (item.lines) {
                        item.lines = item.lines
                            .map((l) => ({
                                ...l,
                                text: (l.text || []).filter((t) => !/\{scripture_[^}]+\}/i.test(t.value || ""))
                            }))
                            .filter((l) => l.text.length > 0)
                    }
                }

                const settings = { backgroundColor: _template.getSetting("backgroundColor") }
                setOutput("slide", { id: "temp", tempItems: items, settings })

                const templateBackground = _template.getSetting("backgroundPath")
                if (templateBackground) {
                    const currentOutput = getFirstActiveOutput()
                    if (currentOutput?.out?.background?.path !== templateBackground) {
                        const currentStyle = get(styles)[currentOutput?.style || ""] || {}
                        const mediaStyle = getMediaStyle(get(media)[templateBackground], currentStyle)
                        setOutput("background", { path: templateBackground, loop: true, muted: true, ...mediaStyle })
                    }
                }
                return
            }
        }

        const fontSize = clean.length > 140 ? 52 : clean.length > 90 ? 60 : 70
        setOutput("slide", {
            id: "temp",
            tempItems: [
                {
                    style: "top: 120px; left: 140px; width: 1640px; height: 840px;",
                    align: "align-items: center; justify-content: center;",
                    lines: [
                        {
                            align: "text-align: center;",
                            text: [
                                {
                                    value: clean,
                                    style: `font-size: ${fontSize}px; font-weight: 700; color: #ffffff; line-height: 1.35;`
                                }
                            ]
                        }
                    ]
                }
            ],
            settings: { backgroundColor: "#0e1118" }
        })
    }

    private static outputUpdate(content: string) {
        this.liveContent = content

        setTimeout(() => {
            // reset output updates when not "manually" played
            this.lastOutputUpdate = 0
        }, 500)
    }

    /////

    private static smartActionTimer: NodeJS.Timeout | null = null
    private static SMART_ACTION_DURATION = 30 * 1000 // 30 seconds
    private static setSmartAction(content: AiSuggestion) {
        aiSmartAction.set(content)

        const TIMEOUT = content.action === "presented" ? 4000 : this.SMART_ACTION_DURATION

        if (this.smartActionTimer) {
            clearTimeout(this.smartActionTimer)
            this.smartActionTimer = null
        }
        this.smartActionTimer = setTimeout(() => {
            this.smartActionTimer = null
            aiSmartAction.update((a) => (a?.id === content.id ? null : a))
        }, TIMEOUT)
    }

    private static readonly DEFAULT_SUGGESTION_MAX_AGE_MS = 5 * 60 * 1000 // 5 minutes
    private static SUGGESTION_LIMIT = 15

    private static getSuggestionMaxAgeMs(): number {
        const sec = get(ai)?.autoFlush?.queueMaxAgeSec
        if (typeof sec === "number") return sec <= 0 ? 0 : sec * 1000
        return this.DEFAULT_SUGGESTION_MAX_AGE_MS
    }

    static pruneExpiredSuggestions() {
        const maxAgeMs = this.getSuggestionMaxAgeMs()
        if (maxAgeMs <= 0) return
        const now = Date.now()
        aiSuggestions.update((list) => {
            const active = list.filter((a) => now - a.timestamp < maxAgeMs)
            return active.length === list.length ? list : active
        })
    }

    private static addSuggestion(content: AiSuggestion) {
        this.setSmartAction(content)
        const maxAgeMs = this.getSuggestionMaxAgeMs()

        aiSuggestions.update((list) => {
            const now = Date.now()

            // remove timed out suggestions when queue auto-flush is active
            let active = maxAgeMs > 0 ? list.filter((a) => now - a.timestamp < maxAgeMs) : [...list]

            // remove duplicate suggestions
            active = active.filter((a) => a.id !== content.id && a.content !== content.content)

            const next = [content, ...active].slice(0, this.SUGGESTION_LIMIT)
            aiRealtimeClient.publish(
                "ai_queue",
                next.map(({ trigger: _trigger, ...rest }) => rest)
            )
            return next
        })
    }

    /////

    private static lastOutputUpdate = 0
    private static outputListener: Unsubscriber | null = null
    private static listenToOutput() {
        if (this.outputListener) return

        let initialized = false
        setTimeout(() => (initialized = true), 1000)

        let previousOutput = ""
        this.outputListener = outputs.subscribe(() => {
            const firstOutput = getFirstActiveOutput()
            const slide = firstOutput?.out?.slide || null

            const slideKey = JSON.stringify(slide)
            if (slideKey === previousOutput) return
            previousOutput = slideKey

            if (initialized) this.lastOutputUpdate = Date.now()
        })
    }
}

setSummaryPointsSink((points, showTitle) => {
    AiManager.syncExtractedSermonPoints(points, showTitle)
})
setThematicScripturesSink((refs) => {
    AiManager.syncThematicScriptures(refs)
})

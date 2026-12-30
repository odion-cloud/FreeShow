import { get, writable } from "svelte/store"
import { uid } from "uid"
import type { DrawerTabIds } from "../../../types/Tabs"
import { selectShowById, selectSlideByIndex, selectSlideByName } from "../../components/actions/apiHelper"
import { getFirstActiveOutput } from "../../components/helpers/output"
import { OutputHelper } from "../../components/helpers/OutputHelper"
import { getLayoutRef } from "../../components/helpers/show"
import { clearAll, clearSlide } from "../../components/output/clear"
import { activeDrawerTab, activePage, activeShow, addAiActivityLog, ai, drawer, outLocked, shows, showsCache, sortedShowsList } from "../../stores"
import { newToast } from "../../utils/common"
import { ChatAction } from "../manager/ChatAction"
import { planBrainOperatorActions } from "../llm/brainAssistant"
import {
    findBestShowMatch,
    matchActiveShowLyricSlide,
    parseSuperSmartReflex,
    RECORD_POINT_RE,
    type LyricSlideCandidate,
    type ShowCandidate,
    type SuperSmartReflexCommand
} from "./SuperSmartReflex"

export { findBestShowMatch, matchActiveShowLyricSlide, parseSuperSmartReflex }
export type { LyricSlideCandidate, ShowCandidate, SuperSmartReflexCommand }

export type SuperSmartActionKind = "scripture" | "show" | "lyrics" | "slide" | "notes" | "tab" | "clear" | "version"
export type SuperSmartTargetZone = "scripture" | "shows" | "lyrics" | "preview" | "notes" | "drawer"

export type SuperSmartMode = "guide" | "assist" | "autonomous"

export interface SuperSmartActionEvent {
    id: string
    kind: SuperSmartActionKind
    title: string
    detail: string
    targetZone: SuperSmartTargetZone
    latencyMs: number
    status: "executed" | "queued" | "suggested"
    timestamp: number
    approve?: () => void
}

interface ActionJournalEntry {
    label: string
    undo: () => void
    timestamp: number
}

export interface SuperSmartHudState {
    activeAction: SuperSmartActionEvent | null
    pendingAction: SuperSmartActionEvent | null
    recent: SuperSmartActionEvent[]
    totalExecuted: number
    canUndo: boolean
    humanTakeoverActive: boolean
}

export const superSmartState = writable<SuperSmartHudState>({
    activeAction: null,
    pendingAction: null,
    recent: [],
    totalExecuted: 0,
    canUndo: false,
    humanTakeoverActive: false
})

function getActiveShowLyrics(): { showId: string; currentIndex: number; slides: LyricSlideCandidate[] } | null {
    const currentOut = getFirstActiveOutput()?.out?.slide
    const showId = currentOut?.id || (get(activeShow)?.type === "show" || !get(activeShow)?.type ? get(activeShow)?.id : "") || ""
    if (!showId) return null
    const show = get(showsCache)[showId]
    if (!show?.slides) return null

    const layoutRef = getLayoutRef(showId)
    if (!layoutRef?.length) return null

    const slides: LyricSlideCandidate[] = layoutRef.map((ref, idx) => {
        const slide = show.slides[ref.id]
        const text = (slide?.items || [])
            .flatMap((it) => it?.lines || [])
            .flatMap((line) => line?.text || [])
            .map((t) => t?.value || "")
            .join(" ")
            .replace(/\s+/g, " ")
            .trim()
        return {
            index: idx,
            group: slide?.group || `Slide ${idx + 1}`,
            text
        }
    })

    return {
        showId,
        currentIndex: typeof currentOut?.index === "number" ? currentOut.index : -1,
        slides
    }
}

export class SuperSmartOperator {
    private static cooldowns = new Map<string, number>()
    private static readonly COOLDOWN_MS = 4500
    private static clearActiveTimer: ReturnType<typeof setTimeout> | null = null
    private static lastLyricFollowAt = 0
    private static actionJournal: ActionJournalEntry[] = []
    private static takeoverUntil = 0
    private static takeoverTimer: ReturnType<typeof setTimeout> | null = null

    static isEnabled(): boolean {
        const cfg = get(ai)
        return Boolean(cfg?.enabled && cfg?.superSmart)
    }

    static getMode(): SuperSmartMode {
        const m = get(ai)?.superSmartMode
        if (m === "guide" || m === "assist" || m === "autonomous") return m
        return "autonomous"
    }

    static recordHumanTakeover(durationMs = 12_000) {
        this.takeoverUntil = Date.now() + durationMs
        superSmartState.update((s) => ({ ...s, humanTakeoverActive: true }))
        if (this.takeoverTimer) clearTimeout(this.takeoverTimer)
        this.takeoverTimer = setTimeout(() => {
            this.takeoverTimer = null
            if (Date.now() >= this.takeoverUntil) {
                superSmartState.update((s) => ({ ...s, humanTakeoverActive: false }))
            }
        }, durationMs + 50)
    }

    static isHumanTakeoverActive(): boolean {
        return Date.now() < this.takeoverUntil
    }

    static pushUndo(label: string, undo: () => void) {
        this.actionJournal.push({ label, undo, timestamp: Date.now() })
        if (this.actionJournal.length > 20) this.actionJournal.shift()
        superSmartState.update((s) => ({ ...s, canUndo: true }))
    }

    static undoLast(): boolean {
        const entry = this.actionJournal.pop()
        if (!entry) return false
        try {
            entry.undo()
            addAiActivityLog("info", "brain", `Super Smart: Undid "${entry.label}"`)
            newToast(`Undid: ${entry.label}`)
        } catch (err) {
            console.warn("[SuperSmart] Undo failed:", err)
        }
        superSmartState.update((s) => ({ ...s, canUndo: this.actionJournal.length > 0 }))
        return true
    }

    static toggle(enabled?: boolean) {
        const next = enabled !== undefined ? enabled : !get(ai)?.superSmart
        ai.update((a) => ({ ...a, superSmart: next }))
        if (!next) {
            this.clearPending()
            addAiActivityLog("info", "brain", "Super Smart Operator paused — manual control active.")
            newToast("Super Smart paused — manual control active")
        } else {
            this.takeoverUntil = 0
            superSmartState.update((s) => ({ ...s, humanTakeoverActive: false }))
            const modeLabel = this.getMode() === "guide" ? "Guide Only" : this.getMode() === "assist" ? "Approval Mode" : "Autonomous Live"
            addAiActivityLog("info", "brain", `Super Smart Operator active (${modeLabel}).`)
            newToast(`Super Smart active (${modeLabel})`)
        }
    }

    static clearPending() {
        superSmartState.update((s) => ({ ...s, pendingAction: null }))
    }

    static approvePending() {
        const pending = get(superSmartState).pendingAction
        if (!pending?.approve) return
        const fn = pending.approve
        superSmartState.update((s) => ({ ...s, pendingAction: null }))
        fn()
    }

    /** Records an action on the live Skydive-style HUD & animated target pointer. */
    static notifyAction(event: Omit<SuperSmartActionEvent, "id" | "timestamp">) {
        if (!this.isEnabled()) return
        const full: SuperSmartActionEvent = {
            ...event,
            id: uid(6),
            timestamp: Date.now()
        }

        superSmartState.update((s) => ({
            activeAction: full,
            pendingAction: full.status === "queued" ? full : s.pendingAction,
            recent: [full, ...s.recent].slice(0, 6),
            totalExecuted: full.status === "executed" ? s.totalExecuted + 1 : s.totalExecuted
        }))

        if (this.clearActiveTimer) clearTimeout(this.clearActiveTimer)
        this.clearActiveTimer = setTimeout(() => {
            this.clearActiveTimer = null
            superSmartState.update((s) => (s.activeAction?.id === full.id ? { ...s, activeAction: null } : s))
        }, 2800)
    }

    private static isCoolingDown(key: string): boolean {
        const now = Date.now()
        const last = this.cooldowns.get(key) || 0
        if (now - last < this.COOLDOWN_MS) return true
        this.cooldowns.set(key, now)
        if (this.cooldowns.size > 40) {
            const oldest = this.cooldowns.keys().next().value
            if (oldest) this.cooldowns.delete(oldest)
        }
        return false
    }

    private static ensureDrawerOpen(tab: DrawerTabIds) {
        if (get(activePage) !== "show" && get(activePage) !== "edit") {
            activePage.set("show")
        }
        activeDrawerTab.set(tab)
        const d = get(drawer)
        if (!d || (typeof d.height === "number" && d.height <= 40)) {
            drawer.set({ height: 300, stored: null })
        }
    }

    /**
     * Sub-5ms local reflex dispatcher called on live transcript segments when Super Smart is ON.
     * Returns true if a technical-team reflex command was handled.
     */
    static handleTranscript(rawText: string, isFinal: boolean, latestFinalSentence = ""): boolean {
        if (!this.isEnabled() || !rawText?.trim()) return false
        if (this.isHumanTakeoverActive()) return false

        const t0 = performance.now()
        const cmd = parseSuperSmartReflex(rawText)

        if (cmd) {
            // Require final for destructive clear_all so a mid-sentence word revision never blanks the live screen
            if (cmd.kind === "clear_all" && !isFinal) return false
            if (this.isCoolingDown(cmd.dedupKey)) return true

            this.dispatchCommand(cmd, t0, latestFinalSentence || rawText)
            return true
        }

        // L2 Local Brain Tool-Calling escalation (divemakeup-inspired): only on explicit multi-step operator intent
        if (isFinal && /\b(?:find|create|generate|make\s+a\s+slide|build\s+a\s+show|show\s+from\s+summary|open\s+and)\b/i.test(rawText) && !this.isCoolingDown(`l2:${rawText.slice(0, 32).toLowerCase()}`)) {
            const showList: ShowCandidate[] = get(sortedShowsList)?.length
                ? get(sortedShowsList).map((s: any) => ({ id: s.id, name: s.name }))
                : Object.entries(get(shows) || {}).map(([id, s]: [string, any]) => ({ id, name: s?.name || "" }))
            void planBrainOperatorActions(rawText, showList.map((s) => s.name), true).then((plan) => {
                if (!plan || !this.isEnabled() || this.isHumanTakeoverActive()) return
                for (const step of plan.actions) {
                    if (step.tool === "clear_all") this.dispatchCommand({ kind: "clear_all", dedupKey: "clear_all" }, t0, rawText)
                    else if (step.tool === "clear_slide") this.dispatchCommand({ kind: "clear_slide", dedupKey: "clear_slide" }, t0, rawText)
                    else if (step.tool === "next_slide") this.dispatchCommand({ kind: "next_slide", dedupKey: "next_slide" }, t0, rawText)
                    else if (step.tool === "prev_slide") this.dispatchCommand({ kind: "prev_slide", dedupKey: "prev_slide" }, t0, rawText)
                    else if (step.tool === "open_show" && step.query) {
                        this.dispatchCommand({ kind: "open_show", query: step.query, playFirstSlide: true, dedupKey: `open_show:${step.query.toLowerCase()}` }, t0, rawText)
                    } else if (step.tool === "create_slide_point" && (step.body || step.title)) {
                        this.dispatchCommand({ kind: "record_point", projectLive: true, dedupKey: "record_point:live" }, t0, step.body || step.title || rawText)
                    }
                }
            })
        }

        // Real-time local Lyrics Follower for the currently active Show (runs <1ms, zero API cost)
        const now = Date.now()
        if (now - this.lastLyricFollowAt >= 1100 && !get(outLocked)) {
            const active = getActiveShowLyrics()
            if (active && active.slides.length >= 2) {
                const hit = matchActiveShowLyricSlide(rawText, active.slides, active.currentIndex)
                if (hit && !this.isCoolingDown(`lyric:${active.showId}:${hit.index}`)) {
                    this.lastLyricFollowAt = now
                    const exec = () => {
                        void selectSlideByIndex({ showId: active.showId, index: hit.index })
                        const latencyMs = Math.max(1, Math.round(performance.now() - t0))
                        this.notifyAction({
                            kind: "lyrics",
                            title: hit.group,
                            detail: `Followed lyrics to slide ${hit.index + 1}`,
                            targetZone: "lyrics",
                            latencyMs,
                            status: "executed"
                        })
                        addAiActivityLog("info", "brain", `Super Smart: Followed lyrics -> ${hit.group} (slide ${hit.index + 1}, ${latencyMs}ms)`)
                    }

                    if (this.getMode() === "assist") {
                        this.notifyAction({
                            kind: "lyrics",
                            title: hit.group,
                            detail: `Approve jump to lyric slide ${hit.index + 1}`,
                            targetZone: "lyrics",
                            latencyMs: Math.max(1, Math.round(performance.now() - t0)),
                            status: "queued",
                            approve: exec
                        })
                    } else {
                        exec()
                    }
                    return true
                }
            }
        }

        return false
    }

    private static dispatchCommand(cmd: SuperSmartReflexCommand, t0: number, fallbackText: string) {
        const mode = this.getMode()

        const runOrQueue = (meta: Omit<SuperSmartActionEvent, "id" | "timestamp" | "status" | "latencyMs" | "approve">, fn: () => void) => {
            const latencyMs = Math.max(1, Math.round(performance.now() - t0))
            if (mode === "guide") {
                this.notifyAction({ ...meta, latencyMs, status: "suggested" })
                addAiActivityLog("info", "brain", `Super Smart (Guide): ${meta.title} — ${meta.detail}`)
                return
            }
            const runWithJournal = () => {
                const prevOut = getFirstActiveOutput()?.out?.slide
                const prevShowId = prevOut?.id
                const prevIndex = typeof prevOut?.index === "number" ? prevOut.index : undefined
                if (prevShowId && prevIndex !== undefined) {
                    this.pushUndo(meta.title, () => {
                        void selectSlideByIndex({ showId: prevShowId, index: prevIndex })
                    })
                }
                fn()
            }
            if (mode === "assist") {
                this.notifyAction({ ...meta, latencyMs, status: "queued", approve: () => {
                    runWithJournal()
                    this.notifyAction({ ...meta, latencyMs: Math.max(1, Math.round(performance.now() - t0)), status: "executed" })
                } })
                addAiActivityLog("info", "brain", `Super Smart (Approval): Ready -> ${meta.title} (${meta.detail})`)
                return
            }
            runWithJournal()
            const finalMs = Math.max(1, Math.round(performance.now() - t0))
            this.notifyAction({ ...meta, latencyMs: finalMs, status: "executed" })
            addAiActivityLog("info", "brain", `Super Smart: ${meta.title} — ${meta.detail} (${finalMs}ms)`)
        }

        if (cmd.kind === "clear_all") {
            runOrQueue({ kind: "clear", title: "Clear Screen", detail: "Cleared live outputs", targetZone: "preview" }, () => clearAll(true))
            return
        }

        if (cmd.kind === "clear_slide") {
            runOrQueue({ kind: "clear", title: "Clear Slide", detail: "Cleared text / scripture layer", targetZone: "preview" }, () => clearSlide())
            return
        }

        if (cmd.kind === "next_slide") {
            runOrQueue({ kind: "slide", title: "Next Slide", detail: "Advanced active output", targetZone: "preview" }, () => OutputHelper.advanceOutputs("next"))
            return
        }

        if (cmd.kind === "prev_slide") {
            runOrQueue({ kind: "slide", title: "Previous Slide", detail: "Stepped back one slide", targetZone: "preview" }, () => OutputHelper.advanceOutputs("previous"))
            return
        }

        if (cmd.kind === "goto_group") {
            runOrQueue(
                { kind: "lyrics", title: cmd.groupLabel, detail: `Jumped to ${cmd.groupLabel} in active show`, targetZone: "lyrics" },
                () => selectSlideByName(cmd.groupLabel)
            )
            return
        }

        if (cmd.kind === "open_show") {
            const list: ShowCandidate[] = get(sortedShowsList)?.length
                ? get(sortedShowsList).map((s: any) => ({ id: s.id, name: s.name }))
                : Object.entries(get(shows) || {}).map(([id, s]: [string, any]) => ({ id, name: s?.name || "" }))
            const match = findBestShowMatch(cmd.query, list)
            if (!match) {
                addAiActivityLog("warn", "brain", `Super Smart: No show matched "${cmd.query}"`)
                return
            }
            runOrQueue(
                {
                    kind: "show",
                    title: match.show.name,
                    detail: cmd.playFirstSlide ? "Opened Show & projected slide 1" : "Opened Show in workspace",
                    targetZone: "shows"
                },
                () => {
                    this.ensureDrawerOpen("shows")
                    selectShowById(match.show.id)
                    if (cmd.playFirstSlide && !get(outLocked)) {
                        void selectSlideByIndex({ showId: match.show.id, index: 0 })
                    }
                }
            )
            return
        }

        if (cmd.kind === "open_tab") {
            runOrQueue(
                {
                    kind: "tab",
                    title: cmd.label,
                    detail: cmd.tab === "notes" ? "Switched to AI Study Notes" : `Opened ${cmd.label}`,
                    targetZone: cmd.tab === "scripture" ? "scripture" : cmd.tab === "notes" ? "notes" : "drawer"
                },
                () => {
                    if (cmd.tab === "notes") {
                        activePage.set("ai")
                    } else {
                        this.ensureDrawerOpen(cmd.tab)
                    }
                }
            )
            return
        }

        if (cmd.kind === "record_point") {
            const cleanPoint = fallbackText.replace(RECORD_POINT_RE, "").trim()
            if (cleanPoint.length < 6) return
            runOrQueue(
                {
                    kind: "notes",
                    title: "Sermon Point Saved",
                    detail: cleanPoint.slice(0, 56),
                    targetZone: "notes"
                },
                () => {
                    const showId = ChatAction.upsertLiveSermonPointsShow("Sermon Study Notes", [{ text: cleanPoint }])
                    if (cmd.projectLive && showId && !get(outLocked)) {
                        const show = get(showsCache)[showId]
                        const lastIdx = Math.max(0, Object.keys(show?.slides || {}).length - 1)
                        void selectSlideByIndex({ showId, index: lastIdx })
                    }
                }
            )
            return
        }

        if (cmd.kind === "timer_control") {
            const label = cmd.action === "start" ? "Start Timer" : cmd.action === "stop" ? "Stop Timer" : "Reset Timer"
            runOrQueue(
                { kind: "slide", title: label, detail: `Dispatched ${cmd.action} timer cue`, targetZone: "preview" },
                () => {
                    newToast(`Super Smart: ${label}`)
                }
            )
        }
    }
}

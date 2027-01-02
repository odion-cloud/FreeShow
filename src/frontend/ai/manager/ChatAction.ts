import { get } from "svelte/store"
import { uid } from "uid"
import { OUTPUT } from "../../../types/Channels"
import type { Item, Overlay, Slide } from "../../../types/Show"
import { history } from "../../components/helpers/history"
import { getLayoutRef } from "../../components/helpers/show"
import { getStyles, removeText } from "../../components/helpers/style"
import { ShowObj } from "../../classes/Show"
import { activeEdit, activeShow, ai, categories, overlays, projects, refreshEditSlide, showsCache, templates } from "../../stores"
import { newToast } from "../../utils/common"
import { translateText } from "../../utils/language"
import { send } from "../../utils/request"

export interface FreeShowAction {
    type: "APPLY_TO_SLIDE" | "CREATE_SLIDE" | "CREATE_TEMPLATE" | "CREATE_OVERLAY" | "CREATE_OUTPUT" | "CREATE_CATEGORY" | "CREATE_PROJECT" | "CREATE_SHOW"
    data: {
        name?: string
        color?: string | null
        category?: string
        icon?: string
        parentFolderId?: string
        projectId?: string
        navigate?: boolean
        slides?: Array<{
            group?: string
            color?: string
            lines?: string[]
        }>
        items?: Array<{
            type?: string
            style: string
            align: string
            textFit?: string
            lines: Array<{
                align: string
                text: Array<{
                    value: string
                    style: string
                }>
            }>
        }>
        [key: string]: any
    }
}

export const chatActionLabels: Record<string, string> = {
    APPLY_TO_SLIDE: "timer.create",
    CREATE_SLIDE: "new.slide",
    CREATE_TEMPLATE: "new.template",
    CREATE_OVERLAY: "new.overlay",
    CREATE_OUTPUT: "settings.new_output",
    CREATE_CATEGORY: "new.category",
    CREATE_PROJECT: "new.project",
    CREATE_SHOW: "new.show"
}

export class ChatAction {
    private static activeSermonShowId: string | null = null
    private static activeSermonSlideKeys = new Set<string>()

    static resetLiveSermonShow() {
        this.activeSermonShowId = null
        this.activeSermonSlideKeys.clear()
    }

    /**
     * Creates or appends live Sermon Point slides into a dedicated "Sermon Notes" category Show
     * headlessly (no activePage / activeShow navigation change).
     */
    static upsertLiveSermonPointsShow(showTitle: string, points: Array<{ text: string; scriptures?: string[] }>): string | null {
        const cleanPoints = (points || [])
            .map((p) => ({ text: (p?.text || "").trim(), scriptures: (p?.scriptures || []).filter(Boolean) }))
            .filter((p) => p.text.length >= 6)
        if (!cleanPoints.length) return null

        const cleanName = (showTitle || "Sermon Study Notes").replace(/^Study Notes:\s*/i, "").trim().slice(0, 60) || "Sermon Study Notes"
        const cache = get(showsCache)
        const existingShow =
            (this.activeSermonShowId && cache[this.activeSermonShowId] ? { id: this.activeSermonShowId, show: cache[this.activeSermonShowId] } : null) ||
            (() => {
                const catMap = get(categories)
                const catId = Object.keys(catMap).find((id) => catMap[id]?.name?.toLowerCase() === "sermon notes")
                if (!catId) return null
                const foundId = Object.keys(cache).find((sid) => cache[sid]?.category === catId && cache[sid]?.name?.toLowerCase() === cleanName.toLowerCase())
                return foundId ? { id: foundId, show: cache[foundId] } : null
            })()

        if (!existingShow) {
            const uniqueInitial: typeof cleanPoints = []
            for (const p of cleanPoints) {
                const key = p.text.toLowerCase()
                if (this.activeSermonSlideKeys.has(key)) continue
                this.activeSermonSlideKeys.add(key)
                uniqueInitial.push(p)
            }
            if (!uniqueInitial.length) return null

            const aiCfg = get(ai)
            const rawPointTpl = aiCfg?.pointTemplateId || ""
            const resolvedPointTpl =
                rawPointTpl === "__same_as_scripture__"
                    ? aiCfg?.scriptureTemplateId || ""
                    : rawPointTpl
            const validPointTpl = resolvedPointTpl && get(templates)[resolvedPointTpl] ? resolvedPointTpl : undefined

            const createdId = this.handle({
                type: "CREATE_SHOW",
                data: {
                    name: cleanName,
                    category: "Sermon Notes",
                    navigate: false,
                    ...(validPointTpl ? { template: validPointTpl } : {}),
                    slides: uniqueInitial.map((p, idx) => ({
                        group: p.scriptures?.length ? `Point ${idx + 1} (${p.scriptures[0]})` : `Point ${idx + 1}`,
                        lines: p.scriptures?.length ? [p.text, p.scriptures.join(" • ")] : [p.text]
                    }))
                }
            })
            if (typeof createdId === "string" && createdId) {
                this.activeSermonShowId = createdId
                return createdId
            }
            return null
        }

        const existingTexts = new Set<string>(this.activeSermonSlideKeys)
        for (const slide of Object.values(existingShow.show.slides || {})) {
            const firstLine = (slide?.items?.[0]?.lines?.[0]?.text?.[0]?.value || "").trim().toLowerCase()
            if (firstLine) existingTexts.add(firstLine)
        }

        const pendingPoints = cleanPoints.filter((p) => !existingTexts.has(p.text.toLowerCase()))
        if (!pendingPoints.length) return existingShow.id

        const baseCount = Object.keys(existingShow.show.slides || {}).length
        showsCache.update((all) => {
            const target = all[existingShow.id]
            if (!target) return all
            if (!target.slides) target.slides = {}
            const activeLayoutId = target.settings?.activeLayout || Object.keys(target.layouts || {})[0]

            pendingPoints.forEach((p, idx) => {
                const key = p.text.toLowerCase()
                if (this.activeSermonSlideKeys.has(key)) return
                this.activeSermonSlideKeys.add(key)

                const slideId = uid()
                const lines = (p.scriptures?.length ? [p.text, p.scriptures.join(" • ")] : [p.text]).map((line, lineIdx) => ({
                    align: "text-align: center;",
                    text: [
                        {
                            value: line,
                            style:
                                lineIdx === 0
                                    ? "font-size: 72px; font-weight: bold; color: #ffffff;"
                                    : "font-size: 46px; font-style: italic; color: #cfd8e3;"
                        }
                    ]
                }))
                target.slides[slideId] = {
                    group: p.scriptures?.length ? `Point ${baseCount + idx + 1} (${p.scriptures[0]})` : `Point ${baseCount + idx + 1}`,
                    color: null,
                    notes: "",
                    settings: {},
                    items: [
                        {
                            type: "text",
                            style: "top: 120px; left: 100px; width: 1720px; height: 840px;",
                            align: "center",
                            lines
                        }
                    ]
                }
                if (activeLayoutId && target.layouts?.[activeLayoutId]?.slides) {
                    target.layouts[activeLayoutId].slides.push({ id: slideId })
                }
            })
            return all
        })

        return existingShow.id
    }

    static handle(action: FreeShowAction | undefined): string | void {
        if (!action) return

        console.log("Chat action:", action)

        // Create "Generated" category

        const formattedItems = this.formatItems(action.data?.items)

        if (action.type === "APPLY_TO_SLIDE") {
            if (!formattedItems.length) {
                newToast(translateText("error.unknown"))
                return
            }

            const active = get(activeEdit)

            if (!active.id) {
                // Show slide
                const currentShowId = get(activeShow)?.id || active.showId || ""
                const ref = getLayoutRef(currentShowId)
                const slideIndex = active.slide ?? 0
                const slideId = ref[slideIndex]?.id

                if (slideId && currentShowId) {
                    history({
                        id: "UPDATE",
                        newData: { data: formattedItems, key: "slides", dataIsArray: true, keys: [slideId], subkey: "items" },
                        oldData: { id: currentShowId },
                        location: { page: "edit", id: "show_key", override: "ai_generated_items" }
                    })
                    refreshEditSlide.set(true)
                    newToast(translateText("actions.done"))
                    return
                }
            } else if (active.type === "overlay") {
                history({
                    id: "UPDATE",
                    newData: { data: formattedItems, key: "items" },
                    oldData: { id: active.id },
                    location: { page: "edit", id: "overlay_items", override: "ai_generated_items" }
                })
                send(OUTPUT, ["OVERLAY"], get(overlays))
                refreshEditSlide.set(true)
                newToast(translateText("actions.done"))
                return
            } else if (active.type === "template") {
                history({
                    id: "UPDATE",
                    newData: { data: formattedItems, key: "items" },
                    oldData: { id: active.id },
                    location: { page: "edit", id: "template_items", override: "ai_generated_items" }
                })
                refreshEditSlide.set(true)
                newToast(translateText("actions.done"))
                return
            }
        }

        if (action.type === "CREATE_OVERLAY") {
            const overlay: Overlay = {
                name: action.data.name || "Untitled",
                color: action.data.color || null,
                category: null,
                items: formattedItems
            }

            const id = uid()
            overlays.update((cur) => ({ ...cur, [id]: overlay }))
            send(OUTPUT, ["OVERLAY"], get(overlays))
            newToast(translateText("new.overlay"))
            return
        }

        if (action.type === "CREATE_TEMPLATE") {
            const template: Overlay = {
                name: action.data.name || "Untitled",
                color: action.data.color || null,
                category: null,
                items: formattedItems
            }

            const id = uid()
            templates.update((cur) => ({ ...cur, [id]: template }))
            newToast(translateText("new.template"))
            return
        }

        if (action.type === "CREATE_SLIDE") {
            const currentShowId = get(activeShow)?.id || get(activeEdit).showId || ""
            if (!currentShowId) {
                newToast("No active show")
                return
            }

            const slideId = uid()
            const newSlide: Slide = {
                group: null,
                color: action.data.color || null,
                notes: "",
                settings: {},
                items: formattedItems
            }

            showsCache.update((cache) => {
                if (!cache[currentShowId]) return cache
                if (!cache[currentShowId].slides) cache[currentShowId].slides = {}
                cache[currentShowId].slides[slideId] = newSlide
                return cache
            })

            refreshEditSlide.set(true)
            newToast(translateText("new.slide"))
            return
        }

        const shouldNavigate = action.data?.navigate ?? get(ai)?.navigateOnShowCreate === true
        const targetPage = shouldNavigate ? "show" : "none"

        if (action.type === "CREATE_CATEGORY") {
            const catName = (action.data?.name || "AI Shows").trim()
            const existingId = Object.keys(get(categories)).find((id) => get(categories)[id]?.name?.toLowerCase() === catName.toLowerCase())
            if (existingId) {
                newToast(`Category "${catName}" ready`)
                return
            }
            const catId = uid()
            history({
                id: "UPDATE",
                newData: { data: { name: catName, icon: action.data?.icon || "folder", ...(action.data?.color ? { color: action.data.color } : {}) } },
                location: { page: targetPage, id: "category_shows", override: catId }
            })
            newToast(`Created category "${catName}"`)
            return
        }

        if (action.type === "CREATE_PROJECT") {
            const projName = (action.data?.name || "New Service Project").trim()
            const projId = uid()
            history({
                id: "UPDATE",
                newData: {
                    data: {
                        name: projName,
                        parent: action.data?.parentFolderId || "/",
                        created: Date.now(),
                        modified: Date.now(),
                        used: Date.now(),
                        shows: []
                    },
                    open: shouldNavigate
                },
                location: { page: targetPage, id: "project", override: projId }
            })
            newToast(`Created project "${projName}"`)
            return
        }

        if (action.type === "CREATE_SHOW") {
            const showName = (action.data?.name || "Untitled Show").trim()
            let categoryId: string | null = null
            if (action.data?.category) {
                const catMap = get(categories)
                const match = Object.keys(catMap).find((id) => catMap[id]?.name?.toLowerCase() === action.data.category!.toLowerCase())
                if (match) {
                    categoryId = match
                } else {
                    categoryId = uid()
                    history({
                        id: "UPDATE",
                        newData: { data: { name: action.data.category, icon: "folder" } },
                        location: { page: targetPage, id: "category_shows", override: categoryId }
                    })
                }
            }

            const showId = uid()
            const layoutId = uid()
            const showObj = new ShowObj(false, categoryId, layoutId, Date.now(), true)
            showObj.name = showName
            if (action.data?.template) {
                showObj.settings.template = action.data.template
            }

            const slideSpecs = action.data?.slides?.length
                ? action.data.slides
                : [{ group: "Main", lines: formattedItems.length ? [] : [showName] }]

            for (let i = 0; i < slideSpecs.length; i++) {
                const spec = slideSpecs[i]
                const slideId = uid()
                const slideItems: Item[] =
                    i === 0 && formattedItems.length
                        ? formattedItems
                        : [
                              {
                                  type: "text",
                                  style: "top: 120px; left: 100px; width: 1720px; height: 840px;",
                                  align: "center",
                                  lines: (spec.lines?.length ? spec.lines : [spec.group || showName]).map((line) => ({
                                      align: "text-align: center;",
                                      text: [{ value: line, style: "font-size: 80px; font-weight: bold; color: #ffffff;" }]
                                  }))
                              }
                          ]
                showObj.slides[slideId] = {
                    group: spec.group || `Slide ${i + 1}`,
                    color: spec.color || null,
                    notes: "",
                    settings: {},
                    items: slideItems
                }
                showObj.layouts[layoutId].slides.push({ id: slideId })
            }

            let targetProjectId = action.data?.projectId
            if (!targetProjectId && action.data?.attachToProjectName) {
                const projMap = get(projects)
                targetProjectId = Object.keys(projMap).find((id) => projMap[id]?.name?.toLowerCase() === String(action.data.attachToProjectName).toLowerCase())
            }

            history({
                id: "UPDATE",
                newData: {
                    data: showObj,
                    open: shouldNavigate,
                    ...(targetProjectId ? { remember: { project: targetProjectId } } : {})
                },
                location: { page: targetPage, id: "show", override: showId }
            })
            newToast(`Created show "${showName}"`)
            return showId
        }

        newToast("Action not supported")
    }

    private static formatItems(rawItems?: any[]): Item[] {
        if (!Array.isArray(rawItems)) return []

        return rawItems.map((_item) => {
            const item: Item = {
                style: this.normalizeItemStyle(_item.style),
                align: _item.align || "",
                lines: Array.isArray(_item.lines) ? _item.lines : []
            }
            if (_item.type) item.type = _item.type
            if (_item.textFit === "shrinkToFit" || _item.textFit === "none") item.textFit = _item.textFit
            return item
        })
    }

    private static normalizeItemStyle(style?: string): string {
        if (!style) return "top: 100px; left: 100px; width: 1720px; height: 880px;"

        const parsed = getStyles(style)
        const CANVAS_WIDTH = 1920
        const CANVAS_HEIGHT = 1080

        let width = 0
        let height = 0
        let hasWidth = false
        let hasHeight = false

        if (parsed.width) {
            hasWidth = true
            if (parsed.width.endsWith("%")) {
                const pct = parseFloat(parsed.width) / 100
                width = Math.round(CANVAS_WIDTH * pct)
                parsed.width = `${width}px`
            } else {
                width = parseFloat(removeText(parsed.width)) || 0
            }
        }

        if (parsed.height) {
            hasHeight = true
            if (parsed.height.endsWith("%")) {
                const pct = parseFloat(parsed.height) / 100
                height = Math.round(CANVAS_HEIGHT * pct)
                parsed.height = `${height}px`
            } else {
                height = parseFloat(removeText(parsed.height)) || 0
            }
        }

        if (parsed.left) {
            if (parsed.left.endsWith("%")) {
                const pct = parseFloat(parsed.left) / 100
                if (pct === 0.5 && !parsed.transform && hasWidth) {
                    parsed.left = `${Math.round((CANVAS_WIDTH - width) / 2)}px`
                } else {
                    parsed.left = `${Math.round(CANVAS_WIDTH * pct)}px`
                }
            }
        }

        if (parsed.top) {
            if (parsed.top.endsWith("%")) {
                const pct = parseFloat(parsed.top) / 100
                if (pct === 0.5 && !parsed.transform && hasHeight) {
                    parsed.top = `${Math.round((CANVAS_HEIGHT - height) / 2)}px`
                } else {
                    parsed.top = `${Math.round(CANVAS_HEIGHT * pct)}px`
                }
            }
        }

        if (!hasWidth) {
            parsed.width = "1720px"
            width = 1720
        }
        if (!hasHeight) {
            parsed.height = "880px"
            height = 880
        }
        if (!parsed.left) {
            parsed.left = `${Math.round((CANVAS_WIDTH - width) / 2)}px`
        }
        if (!parsed.top) {
            parsed.top = `${Math.round((CANVAS_HEIGHT - height) / 2)}px`
        }

        return Object.entries(parsed)
            .map(([k, v]) => `${k}: ${v};`)
            .join(" ")
    }
}

import { beforeEach, describe, expect, it, vi } from "vitest"
import { get, writable } from "svelte/store"

const { historyMock, toastMock } = vi.hoisted(() => ({
    historyMock: vi.fn(),
    toastMock: vi.fn()
}))

vi.mock("../../stores", () => ({
    activeEdit: writable({}),
    activeShow: writable(null),
    ai: writable({ enabled: true, navigateOnShowCreate: false }),
    categories: writable({}),
    overlays: writable({}),
    projects: writable({}),
    refreshEditSlide: writable(false),
    showsCache: writable({}),
    templates: writable({})
}))

vi.mock("../../classes/Show", () => ({
    ShowObj: class MockShowObj {
        name = ""
        category: string | null = null
        slides: Record<string, any> = {}
        layouts: Record<string, any> = {}
        timestamps: Record<string, number> = {}
        constructor(_priv: boolean, cat: string | null, layoutId: string, created: number) {
            this.category = cat
            this.layouts[layoutId] = { name: "Default", notes: "", slides: [] }
            this.timestamps = { created }
        }
    }
}))

vi.mock("../../components/helpers/show", () => ({
    getLayoutRef: () => []
}))

vi.mock("../../components/helpers/style", () => ({
    getStyles: () => ({}),
    removeText: (s: string) => s
}))

vi.mock("../../components/helpers/history", () => ({
    history: historyMock
}))

vi.mock("../../utils/common", () => ({
    newToast: toastMock
}))

vi.mock("../../utils/language", () => ({
    translateText: (k: string) => k
}))

vi.mock("../../utils/request", () => ({
    send: vi.fn()
}))

import { ai, categories, projects, showsCache } from "../../stores"
import { ChatAction } from "./ChatAction"

describe("ChatAction headless show/project/category creation", () => {
    beforeEach(() => {
        historyMock.mockClear()
        toastMock.mockClear()
        ChatAction.resetLiveSermonShow()
        categories.set({})
        projects.set({})
        showsCache.set({})
        ai.set({ enabled: true, navigateOnShowCreate: false })
    })

    it("creates categories without navigating when navigateOnShowCreate is false", () => {
        ChatAction.handle({
            type: "CREATE_CATEGORY",
            data: { name: "Sunday Series" }
        })

        expect(historyMock).toHaveBeenCalledTimes(1)
        const call = historyMock.mock.calls[0][0]
        expect(call.location.page).toBe("none")
        expect(call.location.id).toBe("category_shows")
        expect(call.newData.data.name).toBe("Sunday Series")
    })

    it("creates projects and shows headlessly (open: false) by default", () => {
        ChatAction.handle({
            type: "CREATE_PROJECT",
            data: { name: "Sunday Morning" }
        })

        expect(historyMock).toHaveBeenCalledTimes(1)
        expect(historyMock.mock.calls[0][0].newData.open).toBe(false)
        expect(historyMock.mock.calls[0][0].location.page).toBe("none")

        historyMock.mockClear()
        ChatAction.handle({
            type: "CREATE_SHOW",
            data: {
                name: "Faith Over Fear",
                slides: [{ group: "Point 1", lines: ["Walk by faith, not by sight"] }]
            }
        })

        expect(historyMock).toHaveBeenCalledTimes(1)
        const showCall = historyMock.mock.calls[0][0]
        expect(showCall.newData.open).toBe(false)
        expect(showCall.location.page).toBe("none")
        expect(showCall.location.id).toBe("show")
        expect(showCall.newData.data.name).toBe("Faith Over Fear")
        expect(Object.keys(showCall.newData.data.slides)).toHaveLength(1)
    })

    it("navigates to Show tab when navigateOnShowCreate is explicitly enabled", () => {
        ai.set({ ...get(ai), navigateOnShowCreate: true })
        ChatAction.handle({
            type: "CREATE_SHOW",
            data: { name: "Navigated Show" }
        })

        expect(historyMock).toHaveBeenCalledTimes(1)
        const call = historyMock.mock.calls[0][0]
        expect(call.newData.open).toBe(true)
        expect(call.location.page).toBe("show")
    })

    it("upserts live Sermon Points headlessly into Sermon Notes category Show and deduplicates slides", () => {
        const createdId = ChatAction.upsertLiveSermonPointsShow("Study Notes: The Habit of Gratitude", [
            { text: "Only the truly grateful become great.", scriptures: ["Psalm 34:1"] }
        ])

        expect(typeof createdId).toBe("string")
        expect(historyMock).toHaveBeenCalledTimes(2) // CREATE_CATEGORY ("Sermon Notes") + CREATE_SHOW
        const showCall = historyMock.mock.calls[1][0]
        expect(showCall.newData.open).toBe(false)
        expect(showCall.location.page).toBe("none")
        expect(showCall.newData.data.name).toBe("The Habit of Gratitude")

        // Populate showsCache with created show to test headless incremental slide append & deduplication
        showsCache.set({ [createdId!]: showCall.newData.data })
        historyMock.mockClear()

        ChatAction.upsertLiveSermonPointsShow("The Habit of Gratitude", [
            { text: "Only the truly grateful become great.", scriptures: ["Psalm 34:1"] },
            { text: "Wisdom is the principal thing; get understanding.", scriptures: ["Proverbs 4:7"] }
        ])

        expect(historyMock).not.toHaveBeenCalled()
        const updatedShow = get(showsCache)[createdId!]
        expect(Object.keys(updatedShow.slides)).toHaveLength(2)
    })
})

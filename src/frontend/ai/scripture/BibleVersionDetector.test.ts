import { describe, expect, it, vi } from "vitest"
import { writable } from "svelte/store"

vi.mock("../../stores", () => ({
    ai: writable({ bibleId: "kjv_id" }),
    drawerTabsData: writable({ scripture: { activeSubTab: "kjv_id" } }),
    scriptures: writable({
        kjv_id: { name: "King James Version (KJV)" },
        "487340871a1": { name: "NewKingJamesVersion (487340871a1)" }
    })
}))

vi.mock("../../components/helpers/array", () => ({
    keysToID: (obj: Record<string, any>) => Object.entries(obj || {}).map(([id, val]) => ({ ...val, id }))
}))

vi.mock("../../components/drawer/bible/scripture", () => ({
    getShortBibleName: (name: string) => {
        if (/new\s*king\s*james/i.test(name)) return "NKJV"
        if (/king\s*james/i.test(name)) return "KJV"
        return ""
    }
}))

import { detectBibleVersion, detectBibleVersionSync } from "./BibleVersionDetector"

describe("BibleVersionDetector", () => {
    it("never false-triggers on internal hash IDs or uncued everyday speech", async () => {
        expect(await detectBibleVersion("487340871a1")).toBeNull()
        expect(await detectBibleVersion("For the king came to speak to us today in church")).toBeNull()
        expect(await detectBibleVersion("I saw a new king and new version of songs")).toBeNull()
        expect(await detectBibleVersion("Numbers 3:1 tells us about the sons")).toBeNull()
    })

    it("detects explicit translation switches cleanly without exposing raw hash IDs", async () => {
        const match = await detectBibleVersion("Let us read that in the NKJV version")
        expect(match).not.toBeNull()
        expect(match?.type).toBe("scripture_version")
        expect(match?.content).toBe("NewKingJamesVersion")
        expect(match?.scriptureTranslation).toBe("487340871a1")
    })

    it("supports fast PewBeam-style voice translation commands synchronously (give me / switch to / use)", () => {
        const giveMeNkjv = detectBibleVersionSync("give me NKJV")
        expect(giveMeNkjv?.type).toBe("scripture_version")
        expect(giveMeNkjv?.scriptureTranslation).toBe("487340871a1")

        const useKjv = detectBibleVersionSync("switch to King James", undefined, "487340871a1")
        expect(useKjv?.type).toBe("scripture_version")
        expect(useKjv?.scriptureTranslation).toBe("kjv_id")
    })
})

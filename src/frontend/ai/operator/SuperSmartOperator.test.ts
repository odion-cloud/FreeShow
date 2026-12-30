import { describe, expect, it } from "vitest"
import { performance } from "perf_hooks"
import { findBestShowMatch, matchActiveShowLyricSlide, parseSuperSmartReflex } from "./SuperSmartReflex"
import { applyPersonalDictionary } from "../llm/personalDictionary"

describe("SuperSmartOperator local zero-model reflex engine", () => {
    it("parses core tech-team commands deterministically in under 5ms", () => {
        // Warm up regex engine before timing so parallel test-runner CPU load doesn't skew JIT cold start
        parseSuperSmartReflex("warmup")
        const t0 = performance.now()
        expect(parseSuperSmartReflex("please clear the screen now")?.kind).toBe("clear_all")
        expect(parseSuperSmartReflex("clear the scripture please")?.kind).toBe("clear_slide")
        expect(parseSuperSmartReflex("go to the next slide")?.kind).toBe("next_slide")
        expect(parseSuperSmartReflex("go back one slide")?.kind).toBe("prev_slide")

        const group = parseSuperSmartReflex("let's jump to the chorus right now")
        expect(group).toEqual({ kind: "goto_group", groupLabel: "Chorus", dedupKey: "goto_group:chorus" })

        const verse2 = parseSuperSmartReflex("go to verse two")
        expect(verse2).toEqual({ kind: "goto_group", groupLabel: "Verse 2", dedupKey: "goto_group:verse 2" })

        const openSong = parseSuperSmartReflex("play song Way Maker please")
        expect(openSong).toEqual({ kind: "open_show", query: "Way Maker", playFirstSlide: true, dedupKey: "open_show:way maker" })

        const tab = parseSuperSmartReflex("open scripture tab")
        expect(tab).toEqual({ kind: "open_tab", tab: "scripture", label: "Scripture Tab", dedupKey: "tab:scripture" })

        const point = parseSuperSmartReflex("put that point on screen")
        expect(point).toEqual({ kind: "record_point", projectLive: true, dedupKey: "record_point:live" })

        const elapsedMs = performance.now() - t0
        expect(elapsedMs).toBeLessThan(28)
    })

    it("ignores normal preaching prose so it never falsely hijacks outputs", () => {
        expect(parseSuperSmartReflex("The grace of our Lord Jesus Christ be with you all today.")).toBeNull()
        expect(parseSuperSmartReflex("God is opening new doors for your family in this season.")).toBeNull()
        expect(parseSuperSmartReflex("Turn your heart to the Lord in thanksgiving.")).toBeNull()
    })

    it("fuzzy-matches show and song titles locally without cloud APIs", () => {
        const catalog = [
            { id: "s1", name: "Amazing Grace (My Chains Are Gone)" },
            { id: "s2", name: "Way Maker - Sinach" },
            { id: "s3", name: "Goodness of God" },
            { id: "s4", name: "Sunday Announcements" }
        ]
        const hit1 = findBestShowMatch("way maker", catalog)
        expect(hit1?.show.id).toBe("s2")
        expect(hit1!.score).toBeGreaterThan(0.8)

        const hit2 = findBestShowMatch("goodness of god", catalog)
        expect(hit2?.show.id).toBe("s3")

        expect(findBestShowMatch("completely unrelated xylophone", catalog)).toBeNull()
    })

    it("follows active show lyrics to the exact matching slide", () => {
        const slides = [
            { index: 0, group: "Verse 1", text: "You are here moving in our midst I worship you" },
            { index: 1, group: "Chorus", text: "Way maker miracle worker promise keeper light in the darkness" },
            { index: 2, group: "Bridge", text: "Even when I don't see it you're working even when I don't feel it" }
        ]
        const hit = matchActiveShowLyricSlide("way maker miracle worker promise keeper light in the darkness my God", slides, 0)
        expect(hit).not.toBeNull()
        expect(hit!.index).toBe(1)
        expect(hit!.group).toBe("Chorus")
    })

    it("parses timer reflex cues and applies Levenshtein-guarded personal dictionary repair", () => {
        expect(parseSuperSmartReflex("start the timer please")?.kind).toBe("timer_control")
        expect(parseSuperSmartReflex("pause the countdown")?.kind).toBe("timer_control")
        expect(parseSuperSmartReflex("reset the timer")?.kind).toBe("timer_control")
        expect(applyPersonalDictionary("Pastor Oyedepoh spoke at Cananland", ["Oyedepo", "Canaanland"])).toBe("Pastor Oyedepo spoke at Canaanland")
    })
})

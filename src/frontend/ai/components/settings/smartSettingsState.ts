import { writable, type Writable } from "svelte/store"
import { Main } from "../../../../types/IPC/Main"
import { requestMain } from "../../../IPC/main"
import { smartModuleState } from "../../../stores"

export const smartSettingsTab: Writable<"config" | "models"> = writable("config")
export const highlightedSmartModel: Writable<string> = writable("")

export async function refreshSmartModuleState() {
    try {
        const res = await requestMain(Main.AI_MODULE_STATUS, undefined)
        if (res) {
            smartModuleState.set({
                checked: true,
                installed: Boolean(res.installed),
                running: Boolean(res.running),
                version: res.version || ""
            })
        } else {
            smartModuleState.update((s) => ({ ...s, checked: true }))
        }
    } catch {
        smartModuleState.update((s) => ({ ...s, checked: true }))
    }
}

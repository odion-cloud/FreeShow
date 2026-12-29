import { execFile } from "node:child_process"
import { shell } from "electron"

export interface WinAudioEnhancementStatus {
    supported: boolean
    enhancementsLikely: boolean
    detail: string
}

// Official Windows CoreAudio PKEY_AudioEndpoint_Disable_SysFX GUID in MMDevices Capture FxProperties:
// 0x0 = Audio Enhancements ON, 0x1 = Disabled.
const SYSFX_DISABLE_PKEY = "{1da5d803-d492-4edd-8c23-e0c0ffee7f0e},5"
const CAPTURE_REG_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Capture"

export function checkWindowsAudioEnhancements(): Promise<WinAudioEnhancementStatus> {
    if (process.platform !== "win32") {
        return Promise.resolve({
            supported: false,
            enhancementsLikely: false,
            detail: "Windows Audio Enhancements check applies on Windows PCs."
        })
    }

    return new Promise((resolve) => {
        execFile("reg.exe", ["query", CAPTURE_REG_KEY, "/s", "/v", SYSFX_DISABLE_PKEY], { timeout: 2500, windowsHide: true }, (err, stdout) => {
            if (err || !stdout) {
                resolve({
                    supported: true,
                    enhancementsLikely: false,
                    detail: "Windows audio driver status ready. If mic cuts out mid-service, disable Audio Enhancements in Windows Sound Settings."
                })
                return
            }

            const enabledMatches = (stdout.match(/REG_DWORD\s+0x0\b/gi) || []).length
            const disabledMatches = (stdout.match(/REG_DWORD\s+0x1\b/gi) || []).length
            const enhancementsLikely = enabledMatches > 0

            resolve({
                supported: true,
                enhancementsLikely,
                detail: enhancementsLikely
                    ? `Windows Audio Enhancements enabled on ${enabledMatches} capture endpoint(s). Turning this off prevents built-in mic dropouts.`
                    : disabledMatches > 0
                      ? "Windows Audio Enhancements appear disabled on detected capture endpoints."
                      : "Could not read capture enhancement flags — check Windows Sound Settings if audio gates unexpectedly."
            })
        })
    })
}

export async function openWindowsSoundSettings(): Promise<boolean> {
    if (process.platform !== "win32") return false
    try {
        await shell.openExternal("ms-settings:sound")
        return true
    } catch {
        try {
            execFile("control.exe", ["mmsys.cpl,,1"], { windowsHide: true })
            return true
        } catch {
            return false
        }
    }
}


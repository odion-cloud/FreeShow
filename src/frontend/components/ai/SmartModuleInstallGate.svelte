<script lang="ts">
    import { Main } from "../../../types/IPC/Main"
    import { requestMain } from "../../IPC/main"
    import { mediaDownloads, smartModuleState } from "../../stores"
    import { newToast } from "../../utils/common"
    import Icon from "../helpers/Icon.svelte"
    import MaterialButton from "../inputs/MaterialButton.svelte"

    export let compact = false

    const DOWNLOAD_KEY = "freeshow-smart-module"
    let installing = false
    let errorMsg = ""

    const features = [
        { icon: "microphone", title: "Live Transcript", desc: "Native Rust streaming speech recognition" },
        { icon: "notes", title: "Summary Notes", desc: "Structured sermon outlines and verses" },
        { icon: "scripture", title: "Detection Queue", desc: "Fast scripture and point detection" },
        { icon: "settings", title: "Smart Monitor", desc: "Live audio scene and model controls" }
    ]

    $: dl = $mediaDownloads.get(DOWNLOAD_KEY)
    $: pct = dl && dl.total > 0 ? Math.min(100, Math.max(0, Math.floor((dl.progress / dl.total) * 100))) : 0

    async function installModule() {
        if (installing) return
        installing = true
        errorMsg = ""
        try {
            const res = await requestMain(Main.AI_MODULE_INSTALL, undefined, undefined, 10 * 60 * 1000)
            if (res?.ok && res.status) {
                smartModuleState.set({
                    checked: true,
                    installed: res.status.installed,
                    running: res.status.running,
                    version: res.status.version || "1.1.0"
                })
                newToast(`FreeShow Smart v${res.status.version || "1.1.0"} installed`)
            } else {
                errorMsg = res?.error || "Could not install FreeShow Smart module."
                newToast(errorMsg)
            }
        } catch (err: any) {
            errorMsg = err?.message || "Could not install FreeShow Smart module."
            newToast(errorMsg)
        } finally {
            installing = false
        }
    }
</script>

<div class="gate-shell" class:compact>
    {#if !compact}
        <header class="gate-header">
            <div class="header-left">
                <Icon id="ai" size={1} />
                <span class="view-title">FreeShow Smart</span>
            </div>
            <span class="header-meta">Not Installed</span>
        </header>
    {/if}

    <div class="gate-body">
        <div class="gate-content">
            <div class="lead-icon">
                <Icon id="ai" size={compact ? 1.6 : 2.2} white />
            </div>

            <h2>Install FreeShow Smart</h2>
            <p class="gate-desc">
                FreeShow Smart installs as a separate native Rust module so FreeShow stays fast and lightweight.
                Install it once to unlock the Smart workspace panels inside this tab.
            </p>

            {#if !compact}
                <div class="feature-grid">
                    {#each features as item (item.title)}
                        <div class="feature-cell">
                            <div class="feature-head">
                                <Icon id={item.icon} size={0.95} white />
                                <span class="feature-title">{item.title}</span>
                            </div>
                            <span class="feature-desc">{item.desc}</span>
                        </div>
                    {/each}
                </div>
            {/if}

            <div class="action-area">
                {#if installing || dl?.status === "downloading"}
                    <div class="progress-wrap">
                        <div class="progress-fill" style="width: {pct}%;"></div>
                        <span class="progress-label">Installing FreeShow Smart… {pct}%</span>
                    </div>
                {:else}
                    <MaterialButton
                        variant="contained"
                        icon="download"
                        style="min-height: 44px; padding: 0 24px; border-radius: 0;"
                        on:click={installModule}
                    >
                        Install FreeShow Smart
                    </MaterialButton>
                {/if}
            </div>

            {#if errorMsg}
                <p class="gate-error">{errorMsg}</p>
            {/if}
        </div>
    </div>
</div>

<style>
    .gate-shell {
        display: flex;
        flex-direction: column;
        flex: 1;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        background: var(--primary-darker);
        color: var(--text);
        overflow: hidden;
        box-sizing: border-box;
    }

    .gate-header {
        height: 40px;
        padding: 0 12px;
        background: var(--primary-darkest);
        border-bottom: 1px solid var(--primary-lighter);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-shrink: 0;
    }

    .header-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .view-title {
        font-size: 0.92em;
        font-weight: 700;
        white-space: nowrap;
    }

    .header-meta {
        font-size: 0.78em;
        opacity: 0.6;
        white-space: nowrap;
    }

    .gate-body {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 28px 24px;
        overflow-y: auto;
        overflow-x: hidden;
        min-width: 0;
        box-sizing: border-box;
    }

    .compact .gate-body {
        padding: 16px;
    }

    .gate-content {
        width: 100%;
        max-width: 480px;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        gap: 14px;
        min-width: 0;
        box-sizing: border-box;
    }

    .compact .gate-content {
        gap: 10px;
        max-width: 380px;
    }

    .lead-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0.7;
    }

    /* Override global.css h2/p nowrap rules so text wraps cleanly */
    h2 {
        margin: 0;
        color: var(--text);
        font-size: 1.18em;
        font-weight: 700;
        line-height: 1.3;
        white-space: normal;
        overflow: visible;
        text-overflow: clip;
        overflow-wrap: break-word;
    }

    .gate-desc {
        margin: 0;
        max-width: 44ch;
        color: var(--text);
        font-size: 0.9em;
        line-height: 1.55;
        opacity: 0.78;
        white-space: normal;
        overflow: visible;
        text-overflow: clip;
        overflow-wrap: break-word;
    }

    .feature-grid {
        width: 100%;
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 1px;
        margin-top: 4px;
        background: var(--primary-lighter);
        border: 1px solid var(--primary-lighter);
        text-align: left;
        box-sizing: border-box;
    }

    .feature-cell {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 12px 14px;
        background: var(--primary-darkest);
        min-width: 0;
        box-sizing: border-box;
    }

    .feature-head {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .feature-title {
        font-size: 0.88em;
        font-weight: 600;
        color: var(--text);
        white-space: normal;
        overflow-wrap: break-word;
    }

    .feature-desc {
        font-size: 0.78em;
        line-height: 1.4;
        color: var(--text);
        opacity: 0.68;
        white-space: normal;
        overflow-wrap: break-word;
    }

    .action-area {
        margin-top: 6px;
        width: 100%;
        display: flex;
        justify-content: center;
    }

    .action-area :global(button:active) {
        transform: scale(0.96);
    }

    .progress-wrap {
        position: relative;
        width: 100%;
        max-width: 300px;
        height: 44px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--primary-darkest);
        border: 1px solid var(--primary-lighter);
        overflow: hidden;
    }

    .progress-fill {
        position: absolute;
        inset: 0 auto 0 0;
        background: var(--secondary);
        opacity: 0.28;
        transition: width 0.15s linear;
    }

    .progress-label {
        position: relative;
        z-index: 1;
        font-size: 0.88em;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }

    .gate-error {
        margin: 0;
        max-width: 44ch;
        font-size: 0.85em;
        line-height: 1.45;
        color: #f87171;
        white-space: normal;
        overflow: visible;
        text-overflow: clip;
        overflow-wrap: break-word;
    }
</style>

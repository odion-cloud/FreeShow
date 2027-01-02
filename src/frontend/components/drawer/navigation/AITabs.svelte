<script lang="ts">
    import type { AIProviderId } from "../../../../types/ai/Ai"
    import { Main } from "../../../../types/IPC/Main"
    import { requestMain } from "../../../IPC/main"
    import { activePage, ai, drawerTabsData, scriptures, settingsTab, templates } from "../../../stores"
    import { resetLocalBrainAvailability } from "../../../ai/llm/llmManager"
    import { llmSession } from "../../../ai/llm/llmSession"
    import { keysToID, sortByName } from "../../helpers/array"
    import Icon from "../../helpers/Icon.svelte"
    import MaterialButton from "../../inputs/MaterialButton.svelte"
    import MaterialDropdown from "../../inputs/MaterialDropdown.svelte"
    import MaterialToggleSwitch from "../../inputs/MaterialToggleSwitch.svelte"

    $: bibleOptions = sortByName(keysToID($scriptures)).map((b) => ({
        value: b.id,
        label: b.name || b.id
    }))
    $: selectedBible = ($ai.bibleId && $scriptures[$ai.bibleId] ? $ai.bibleId : $drawerTabsData?.scripture?.activeSubTab) || bibleOptions[0]?.value || ""

    $: sortedTemplates = sortByName(keysToID($templates)).map((t) => ({
        value: t.id,
        label: t.name || t.id
    }))
    $: scriptureTemplateOptions = [{ value: "", label: "Default (Scripture Drawer)" }, ...sortedTemplates]
    $: pointTemplateOptions = [
        { value: "", label: "Plain Dark Slide" },
        { value: "__same_as_scripture__", label: "Same as Scripture Template" },
        ...sortedTemplates
    ]

    const brainProviderOptions = [
        { value: "none", label: "Off (0 MB RAM)" },
        { value: "kilo", label: "Kilo Free (No Key · 0 MB RAM)" },
        { value: "local_llama", label: "Local Tiny Brain (Offline GGUF)" },
        { value: "openai_compat", label: "Local OpenAI-Compatible" },
        { value: "ollama", label: "Local Ollama" },
        { value: "google", label: "Google Gemini" },
        { value: "openai", label: "OpenAI" },
        { value: "anthropic", label: "Anthropic Claude" }
    ]

    $: brainProvider = ($ai.llm?.provider || "none") as AIProviderId | "none"
    $: brainModel = $ai.llm?.model || ""

    let modelOptions: Array<{ value: string; label: string }> = []
    let loadedForProvider = ""

    $: if (brainProvider !== loadedForProvider) {
        loadedForProvider = brainProvider
        void loadModels(brainProvider)
    }

    async function loadModels(provider: AIProviderId | "none") {
        if (!provider || provider === "none") {
            modelOptions = []
            return
        }
        try {
            const list = await requestMain(Main.AI_GET_MODELS, { providerId: provider })
            modelOptions = Array.isArray(list) ? list.map((m: any) => ({ value: m.id, label: m.name || m.id })) : []
        } catch {
            modelOptions = []
        }
    }

    function updateRoot(key: string, value: any) {
        ai.update((a) => ({ ...a, [key]: value }))
    }

    function selectBible(bibleId: string) {
        updateRoot("bibleId", bibleId)
        drawerTabsData.update((d) => {
            if (!d.scripture) d.scripture = { enabled: true, activeSubTab: bibleId }
            else d.scripture.activeSubTab = bibleId
            return d
        })
    }

    function setBrainProvider(provider: string) {
        resetLocalBrainAvailability()
        ai.update((a) => ({
            ...a,
            llm: { ...(a.llm || {}), provider, model: provider === "kilo" ? "kilo-auto/free" : "" }
        }))
        if (provider !== "local_llama") {
            void requestMain(Main.AI_SETUP, { action: "stop_brain", engineId: provider }).catch(() => {})
        }
        void llmSession.refreshConfig()
    }

    function setBrainModel(model: string) {
        resetLocalBrainAvailability()
        ai.update((a) => ({
            ...a,
            llm: { ...(a.llm || {}), model }
        }))
        if (brainProvider === "local_llama") {
            void requestMain(Main.AI_SETUP, { action: "stop_brain", engineId: model }).catch(() => {})
        }
        void llmSession.refreshConfig()
    }

    function openSmartSettings() {
        settingsTab.set("ai")
        activePage.set("settings")
    }
</script>

<div class="smart-controls-view">
    <header class="panel-header">
        <div class="header-content">
            <Icon id="options" size={1.0} />
            <span class="view-title">Smart Controls</span>
        </div>
        <div class="header-actions-row">
            <MaterialButton icon="settings" style="border-radius: 0;" title="Open Smart Settings" on:click={openSmartSettings} />
        </div>
    </header>

    <div class="controls-scroll">
        <section class="control-group">
            <div class="group-label">Presentation Templates</div>

            {#if bibleOptions.length > 0}
                <MaterialDropdown label="Bible Version" options={bibleOptions} value={selectedBible} on:change={(e) => selectBible(e.detail)} />
            {/if}

            <MaterialDropdown
                label="Scripture Template"
                options={scriptureTemplateOptions}
                value={$ai.scriptureTemplateId || ""}
                on:change={(e) => updateRoot("scriptureTemplateId", e.detail)}
            />

            <MaterialDropdown
                label="Sermon Point Template"
                options={pointTemplateOptions}
                value={$ai.pointTemplateId || ""}
                on:change={(e) => updateRoot("pointTemplateId", e.detail)}
            />
        </section>

        <section class="control-group">
            <div class="group-label">AI Brain</div>

            <MaterialDropdown
                label="Brain Engine"
                options={brainProviderOptions}
                value={brainProvider}
                on:change={(e) => setBrainProvider(e.detail)}
            />

            {#if brainProvider !== "none" && modelOptions.length > 0}
                <MaterialDropdown
                    label="Brain Model"
                    options={modelOptions}
                    value={brainModel || modelOptions[0]?.value || ""}
                    on:change={(e) => setBrainModel(e.detail)}
                />
            {/if}

            {#if brainProvider !== "none"}
                <MaterialToggleSwitch
                    label="Repair Misheard Scriptures"
                    checked={$ai.brainScriptureRepair !== false}
                    on:change={(e) => updateRoot("brainScriptureRepair", e.detail)}
                />
            {/if}
        </section>

        <section class="control-group">
            <div class="group-label">Quick Toggles</div>

            <MaterialToggleSwitch
                label="Auto-Update Summary Notes"
                checked={$ai.autoNotes !== false}
                on:change={(e) => updateRoot("autoNotes", e.detail)}
            />

            <MaterialToggleSwitch
                label="Detect Sermon Points"
                checked={$ai.detectPoints !== false}
                on:change={(e) => updateRoot("detectPoints", e.detail)}
            />

            <MaterialToggleSwitch
                label="Super Smart Operator"
                checked={Boolean($ai.superSmart)}
                on:change={(e) => updateRoot("superSmart", e.detail)}
            />
        </section>
    </div>

    <footer class="panel-footer">
        <MaterialButton variant="outlined" icon="settings" style="width: 100%; min-height: 40px;" on:click={openSmartSettings}>
            All Smart Settings
        </MaterialButton>
    </footer>
</div>

<style>
    .smart-controls-view {
        display: flex;
        flex-direction: column;
        height: 100%;
        background-color: var(--primary-darker);
        min-width: 0;
        box-sizing: border-box;
    }

    .panel-header {
        padding: 0 12px;
        background-color: var(--primary-darkest);
        border-bottom: 1px solid var(--primary-lighter);
        height: 40px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-shrink: 0;
    }

    .header-content {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }

    .view-title {
        font-size: 0.9em;
        font-weight: 600;
        color: var(--text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .header-actions-row {
        display: flex;
        flex-direction: row;
        flex-wrap: nowrap;
        flex-shrink: 0;
        align-items: center;
        gap: 4px;
    }

    .controls-scroll {
        flex: 1;
        overflow-y: auto;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 14px;
    }

    .control-group {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--primary-lighter);
    }

    .control-group:last-child {
        border-bottom: none;
        padding-bottom: 0;
    }

    .group-label {
        font-size: 0.76em;
        font-weight: 700;
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--text);
        opacity: 0.72;
        padding: 0 2px;
    }

    .panel-footer {
        padding: 8px 10px;
        border-top: 1px solid var(--primary-lighter);
        background-color: var(--primary-darkest);
        flex-shrink: 0;
    }
</style>

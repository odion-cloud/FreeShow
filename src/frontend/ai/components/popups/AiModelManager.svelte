<script lang="ts">
    import Icon from "../../../components/helpers/Icon.svelte"
    import T from "../../../components/helpers/T.svelte"
    import HRule from "../../../components/input/HRule.svelte"
    import Link from "../../../components/inputs/Link.svelte"
    import MaterialButton from "../../../components/inputs/MaterialButton.svelte"
    import MaterialDropdown from "../../../components/inputs/MaterialDropdown.svelte"
    import { ai, popupData } from "../../../stores"
    import LlmFiles from "./LlmFiles.svelte"
    import LlmOptions from "./LlmOptions.svelte"

    const mode = $popupData.mode
    popupData.set({})

    $: sttOptions = $ai.stt || {}

    function updateValue(key: string, value: any) {
        ai.update((a) => {
            const keys = key.toString().split(".")
            if (keys.length === 1) {
                a[key] = value
                return a
            }

            if (!a[keys[0]]) a[keys[0]] = {}
            a[keys[0]][keys[1]] = value

            return a
        })
    }

    const sttEngines = [
        { value: "sherpa-parakeet-v2-en", label: "Sherpa Parakeet v2 EN (460 MB — Best CPU Accuracy + 3.7x RT)" },
        { value: "tinyasr-en", label: "Telegram TinyASR INT4 (38 MB — Ultra-Light ~46 MB RAM)" },
        { value: "earshot-nano-q4", label: "Cohere Nano GPU (272 MB — WebGPU)" },
        { value: "cohere-nano-q4", label: "Cohere Nano CPU Q4 (257 MB — Multi-language CPU)" }
    ]
    $: selectedSttEngine = sttOptions.modelVariant || "cohere-nano-q4"

    let showMore = false
</script>

{#if !mode}
    <MaterialButton class="popup-options {showMore ? 'active' : ''}" icon="options" iconSize={1.3} title={showMore ? "actions.close" : "create_show.more_options"} on:click={() => (showMore = !showMore)} white />
{/if}

{#if !mode || mode === "setup"}
    <div style="display: flex;justify-content: center;font-size: 0.9em;">
        <Link url="https://freeshow.app/docs/smart">
            <T id="main.docs" />
            <Icon id="launch" white />
        </Link>
    </div>
{/if}

{#if !mode || mode === "transcription" || mode === "setup"}
    {#if !mode || mode === "setup"}
        <!-- Speech to text -->
        <HRule title="ai.transcription" />
    {/if}

    <MaterialDropdown label="ai.engine" options={sttEngines} value={selectedSttEngine} on:change={(e) => { updateValue("stt.modelVariant", e.detail); updateValue("stt.engine", String(e.detail).startsWith("earshot-") ? "earshot" : "tstt") }} />
{/if}

{#if !mode || mode === "llm"}
    {#if !mode}
        <!-- LLM -->
        <HRule title="LLM" />
    {/if}

    <LlmOptions />
{/if}

{#if showMore}
    <!-- Download manager -->
    <HRule title="settings.files" />

    <LlmFiles />
{/if}

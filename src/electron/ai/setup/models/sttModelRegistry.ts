export interface PinnedModelFile {
    file: string
    url: string
    sha256: string
    size?: number
}

export interface SttModelDefinition {
    id: string
    name: string
    description?: string
    runtime: "tstt" | "earshot" | "addon" | "sherpa" | "brain" | "tinyasr" | "kirinki" | "miskal"
    totalBytes: number
    revision: string
    /** Custom destination folder relative to userData/bin when runtime === "addon" */
    binSubdir?: string
    /** Optional archive download (.tar.bz2/.zip) extracted into model directory */
    archiveUrl?: string
    /** Manifest-based Hugging Face repository URL for Earshot WebGPU ONNX models */
    earshotBaseUrl?: string
    /** Chunked manifest JSON from tstt.spelabs.ai (downloaded part-by-part, verified per part + combined SHA-256) */
    chunkedManifestUrl?: string
    chunkedOutputFile?: string
    chunkedSha256?: string
    files: PinnedModelFile[]
}

const PEEL_LISTEN_71MB_BASE = "https://huggingface.co/BananaPeelLabs/peel-listen-1/resolve/main/71mb"
const MISKAL_EN_BASE = "https://huggingface.co/freyavoice/miskal-en/resolve/main"
const KIRINKI_110M_ONNX_BASE = "https://huggingface.co/FeanorLabs/Kirinki-110M/resolve/main/onnx"
const SHERPA_PARAKEET_V2_TAR_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2"
const SHERPA_ENHANCE_BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models"

/**
 * Curated < 1 GB model registry — bloated (>= 1 GB) and proven slow/weak models have been pruned.
 * All models here are verified fast & practical for live church preaching.
 */
export const STT_MODEL_REGISTRY: Record<string, SttModelDefinition> = {
    "peel-listen-1": {
        id: "peel-listen-1",
        name: "Peel Listen 1 (71 MB INT8 — Fastest & Cleanest)",
        description: "31.1× RT on 2 CPU threads with strong accent accuracy, built-in casing, and punctuation.",
        runtime: "sherpa",
        totalBytes: 70_734_559,
        revision: "peel-listen-1-71mb-v1",
        files: [
            { file: "encoder.int8.onnx", url: `${PEEL_LISTEN_71MB_BASE}/encoder.int8.onnx`, sha256: "", size: 69_150_050 },
            { file: "decoder.int8.onnx", url: `${PEEL_LISTEN_71MB_BASE}/decoder.int8.onnx`, sha256: "", size: 1_317_934 },
            { file: "joiner.int8.onnx", url: `${PEEL_LISTEN_71MB_BASE}/joiner.int8.onnx`, sha256: "", size: 261_395 },
            { file: "tokens.txt", url: `${PEEL_LISTEN_71MB_BASE}/tokens.txt`, sha256: "", size: 5_180 }
        ]
    },
    "tinyasr-en": {
        id: "tinyasr-en",
        name: "Telegram TinyASR INT4 (Ultra-Light ~80 MB RAM)",
        description: "35 MB INT4 Rust SIMD streaming recognizer by Telegram (low RAM, built-in Silero VAD).",
        runtime: "tinyasr",
        totalBytes: 38_000_000,
        revision: "tinyasr-en-ru-uk-v1",
        files: [
            { file: "tinyasr-mt-relaxed.wasm", url: "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr-mt-relaxed.wasm", sha256: "" },
            { file: "tinyasr-mt.wasm", url: "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr-mt.wasm", sha256: "" },
            { file: "tinyasr-relaxed.wasm", url: "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr-relaxed.wasm", sha256: "" },
            { file: "tinyasr.wasm", url: "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm", sha256: "" },
            { file: "silero_vad.onnx.gz", url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz", sha256: "" },
            { file: "en-ru-uk.tzf.gz", url: "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/en-ru-uk.tzf.gz", sha256: "" }
        ]
    },
    "miskal-en": {
        id: "miskal-en",
        name: "Freya Miskal Nano EN (7.7 MB Pure Rust — Ultra-Light)",
        description: "7.7 MB Apache-2.0 looped Conformer + ternary LM (<40 MB RAM, ultra-fast pure-Rust CPU engine).",
        runtime: "miskal",
        totalBytes: 7_751_628,
        revision: "miskal-en-lm-v1",
        files: [
            { file: "miskal-en.fry", url: `${MISKAL_EN_BASE}/miskal-en.fry`, sha256: "", size: 5_854_208 },
            { file: "miskal-en-lm.tlm", url: `${MISKAL_EN_BASE}/miskal-en-lm.tlm`, sha256: "", size: 1_881_486 },
            { file: "spm-en-1024-v1.model", url: `${MISKAL_EN_BASE}/spm-en-1024-v1.model`, sha256: "", size: 15_934 }
        ]
    },
    "kirinki-110m": {
        id: "kirinki-110m",
        name: "Kirinki-110M (Parakeet TDT INT8 — Native Rust ORT)",
        description: "19.1× RT English dictation ONNX model (runs via FreeShow Smart native Rust module).",
        runtime: "kirinki",
        totalBytes: 193_135_865,
        revision: "kirinki-110m-onnx-v1",
        files: [
            { file: "encoder.int8.onnx", url: `${KIRINKI_110M_ONNX_BASE}/encoder.int8.onnx`, sha256: "", size: 171_686_196 },
            { file: "decoder.onnx", url: `${KIRINKI_110M_ONNX_BASE}/decoder.onnx`, sha256: "", size: 15_752_956 },
            { file: "joint_decision.onnx", url: `${KIRINKI_110M_ONNX_BASE}/joint_decision.onnx`, sha256: "", size: 5_598_716 },
            { file: "parakeet_vocab.json", url: `${KIRINKI_110M_ONNX_BASE}/parakeet_vocab.json`, sha256: "", size: 11_054 },
            { file: "fb.bin", url: `${KIRINKI_110M_ONNX_BASE}/fb.bin`, sha256: "", size: 82_240 },
            { file: "window.bin", url: `${KIRINKI_110M_ONNX_BASE}/window.bin`, sha256: "", size: 1_600 },
            { file: "mel_frontend.npz", url: `${KIRINKI_110M_ONNX_BASE}/mel_frontend.npz`, sha256: "", size: 3_103 }
        ]
    },
    "sherpa-parakeet-v2-en": {
        id: "sherpa-parakeet-v2-en",
        name: "Sherpa Parakeet TDT 0.6B v2 EN (INT8 + Hotwords)",
        description: "NVIDIA English-only 5.9% WER FastConformer TDT (3.7× RT CPU, highest local accuracy).",
        runtime: "sherpa",
        totalBytes: 482_440_461,
        revision: "sherpa-parakeet-v2-int8-2025-05-06",
        archiveUrl: SHERPA_PARAKEET_V2_TAR_URL,
        files: []
    },
    "cohere-nano-q4": {
        id: "cohere-nano-q4",
        name: "Cohere Transcribe 2 Nano (CPU 4-bit)",
        description: "2.4× RT CPU with strong accent recovery, clean punctuation, and noisy-room accuracy.",
        runtime: "tstt",
        totalBytes: 257_251_836,
        revision: "cohere-v2-q4",
        chunkedManifestUrl: "https://tstt.spelabs.ai/models/cohere_nano.q4.tstt.json",
        chunkedOutputFile: "cohere_nano.q4.tstt",
        chunkedSha256: "6aa6585dd473c971d7029cbce13bf3293f885aee09c13f0fe8aa21b6093809ca",
        files: []
    },
    "earshot-nano-q4": {
        id: "earshot-nano-q4",
        name: "Cohere Transcribe 2 Nano (Earshot WebGPU)",
        description: "GPU-accelerated inference when Hardware Acceleration is active.",
        runtime: "earshot",
        totalBytes: 271_648_500,
        revision: "earshot-nano-q4",
        earshotBaseUrl: "https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/main",
        files: []
    },
    "minko-voice-isolation": {
        id: "minko-voice-isolation",
        name: "Minko Voice Isolation (PIT INT8 — Optional)",
        description: "8.3 MB speaker-separation ONNX (0.5× RT on laptop CPU — OFF by default; experimental).",
        runtime: "addon",
        binSubdir: "voice-isolation",
        totalBytes: 8_280_202,
        revision: "minko-voicelock-pit-int8-v1",
        files: [
            {
                file: "voicelock_pit_int8.onnx",
                url: "https://blog.mgechev.com/assets/hearus/voicelock_pit_int8.onnx",
                sha256: "",
                size: 8_280_202
            }
        ]
    },
    "gtcrn-denoiser": {
        id: "gtcrn-denoiser",
        name: "GTCRN 16 kHz AI Denoiser",
        description: "Ultra-fast 536 KB MIT neural speech denoiser (16 ms hop) paired with Observation Adding.",
        runtime: "addon",
        binSubdir: "speech-denoiser/gtcrn",
        totalBytes: 535_638,
        revision: "gtcrn-simple-1",
        files: [
            {
                file: "gtcrn_simple.onnx",
                url: `${SHERPA_ENHANCE_BASE}/gtcrn_simple.onnx`,
                sha256: "",
                size: 535_638
            }
        ]
    },
    "dpdfnet-denoiser": {
        id: "dpdfnet-denoiser",
        name: "DPDFNet Heavy Room AI Denoiser",
        description: "8.8 MB Apache-2.0 Dual-Path RNN noise/reverb suppressor (10 ms hop) for loud sanctuary HVAC/crowd rooms.",
        runtime: "addon",
        binSubdir: "speech-denoiser/dpdfnet",
        totalBytes: 8_791_035,
        revision: "dpdfnet-baseline-1",
        files: [
            {
                file: "dpdfnet_baseline.onnx",
                url: `${SHERPA_ENHANCE_BASE}/dpdfnet_baseline.onnx`,
                sha256: "",
                size: 8_791_035
            }
        ]
    },
    "yamnet-scene": {
        id: "yamnet-scene",
        name: "YAMNet Sanctuary Scene Classifier",
        description: "Google AudioSet 521-class model for detecting worship singing, congregation applause/shouts, and choir pads.",
        runtime: "addon",
        binSubdir: "scene-classifier",
        totalBytes: 4_337_000,
        revision: "yamnet-1",
        files: [
            {
                file: "yamnet.tflite",
                url: "https://huggingface.co/litert-community/MediaPipe-AudioClassifier-YAMNet/resolve/main/yamnet.tflite",
                sha256: ""
            },
            {
                file: "yamnet_label_list.txt",
                url: "https://huggingface.co/litert-community/MediaPipe-AudioClassifier-YAMNet/resolve/main/yamnet_label_list.txt",
                sha256: ""
            }
        ]
    },
    "wespeaker-voice-lock": {
        id: "wespeaker-voice-lock",
        name: "Pastor Voice Lock (WeSpeaker ResNet34)",
        description: "27 MB neural voice-print matcher that locks onto the enrolled pulpit preacher and suppresses nearby crowd chatter.",
        runtime: "addon",
        binSubdir: "voice-lock",
        totalBytes: 27_900_000,
        revision: "wespeaker-1",
        files: [
            {
                file: "voxceleb_resnet34_LM.onnx",
                url: "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx",
                sha256: ""
            }
        ]
    },
    "brain-lfm25-350m": {
        id: "brain-lfm25-350m",
        name: "LiquidAI LFM2.5 350M Instruct (229 MB — Recommended Fast Brain)",
        description: "Fast hybrid CPU/GPU local LLM (354M params, 32K ctx) built for structured JSON & sermon outlines.",
        runtime: "brain",
        totalBytes: 229_000_000,
        revision: "lfm2.5-350m-q4_k_m-v1",
        files: [
            {
                file: "model.gguf",
                url: "https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/resolve/main/LFM2.5-350M-Q4_K_M.gguf",
                sha256: "",
                size: 229_000_000
            }
        ]
    },
    "brain-qwen25-05b": {
        id: "brain-qwen25-05b",
        name: "Qwen 2.5 0.5B Instruct (Tiny Brain GGUF)",
        description: "Fast CPU/Vulkan local LLM for live WSF sermon outline notes, typo cleanup, and point extraction.",
        runtime: "brain",
        totalBytes: 491_400_032,
        revision: "qwen2.5-0.5b-instruct-q4_k_m-v1",
        files: [
            {
                file: "model.gguf",
                url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
                sha256: "",
                size: 491_400_032
            }
        ]
    },
    "brain-qwen3-06b": {
        id: "brain-qwen3-06b",
        name: "Qwen 3 0.6B Instruct (Sharp JSON Brain GGUF)",
        description: "Crisp non-thinking JSON Brain (~397 MB) for structured WSF sermon outlines and scripture repair.",
        runtime: "brain",
        totalBytes: 396_705_472,
        revision: "qwen3-0.6b-q4_k_m-v1",
        files: [
            {
                file: "model.gguf",
                url: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf",
                sha256: "",
                size: 396_705_472
            }
        ]
    }
}

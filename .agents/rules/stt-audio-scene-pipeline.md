---
description: Standards for FreeShow Smart audio capture DSP, Silero VAD, 4-state sanctuary scene classification, Cloud/Local STT drivers, and Bible phonetic recovery
---

# Audio DSP, Scene Engine & STT Pipeline Rules

- **Capture DSP, Far-Field Gain & Anti-Hallucination:**
  - Open `AudioContext` at the native device sample rate and resample to `16 kHz` with a **25-tap Hann windowed-sinc FIR low-pass filter** — never a naive box-filter average.
  - Default Chromium `autoGainControl: false`, `noiseSuppression: false`, and `echoCancellation: false` on pulpit, sanctuary room, and soundboard inputs (WebRTC AGC boosts fan noise during pauses). Use `@sapphi-red/web-noise-suppressor` (`RnnoiseWorkletNode` / `SpeexWorkletNode`) + Soft-Knee Pulpit RMS Gain + `GainNode(0)` termination, keeping worklet hops `<= 40 ms` (`640` samples).
  - Always gate speech through **Silero VAD (`@ricky0123/vad-web` with explicit `model: "v5"`)** before STT decoding or cloud streaming so quiet room air cannot hallucinate or burn cloud minutes.
  - Enforce `filterForeignHallucinations()` on `language === "en"` after phonetic Bible recovery so multilingual vocabularies never leak foreign phrases on low-SNR audio.

- **Four-State Sanctuary Scene Engine (`$aiScene`):**
  - Classify audio into `"speech" | "worship" | "crowd_reaction" | "prayer"` using custom audited FFT spectral flatness/flux/harmonicity + **Google YAMNet (`yamnet.tflite`, explicit `sampleRate: 16000`)** + Prayer lexical/cadence cues.
  - Never install or use `meyda@5.6.3` `spectralFlux` (confirmed negative array-indexing bug `#852`).
  - Handle congregation shouting (`"Amen!"`, applause, cheering) with transient `1.5s` cooldown tagging instead of polluting Summary Notes, and switch Prayer Mode cleanly while respecting `allowScriptureDuringPrayer`.

- **Cloud WS Traps & License Hygiene:**
  - **Speechmatics:** `model: "enhanced"` (`wss://global.rt.speechmatics.com/v2/`), no `language_hints` unless `multi`, ping-warmed `SilenceGate`.
  - **AssemblyAI v3:** raw `Authorization` header with **no** `Bearer` prefix, `include_partial_turns=true` (no `format_turns`), `<=100` `keyterms_prompt`.
  - **ElevenLabs Scribe Live:** never combine `filter_background_audio=true` with `include_timestamps=true`; manage the unconfigurable `15s` idle disconnect cleanly.
  - **Deepgram Nova-3:** never pass `language_hint` with `language=en`, stay within `500` keyterm tokens, and ignore `UtteranceEnd` when `last_word_end === -1`.
  - **Moonshine WASM:** use `Transcriber.createStream({ updateInterval: 0.15 })`, strip commas from keyterms, and coerce 64-bit `TranscriptLine.id` / `speakerId` strictly as strings.
  - Reject HF-gated or branding-encumbered models (*VoxNexus Community 1.0*) when MIT/Apache-2.0 alternatives exist.


---
name: stt-benchmarking
description: Run scripts/benchmarkStt.mjs against workspace clean, accented, silence, worship, applause, and prayer WAV fixtures before altering any STT driver, VAD gate, or scene classifier
---

# STT Benchmarking Verification Procedure

1. Run unit tests for audio, scripture, scene, and polisher suites:
   ```powershell
   npm run test:unit
   ```
2. Run offline STT benchmark against workspace WAV samples (`test_wavs/0.wav`, `1.wav`, or custom sermon recordings):
   ```powershell
   node scripts/benchmarkStt.mjs --wav "<path-to-wav>" --ref "<expected transcript>"
   ```
3. Confirm:
   - Pure silence (`60s` fan/AC noise WAV) emits **`0` hallucinated words**.
   - Worship music/singing switches `$aiScene` to `"worship"` and triggers **`0` false Bible slides**.
   - Congregation applause / `"Amen!"` flips `$aiScene` transiently (`"crowd_reaction"`) and recovers within `1.5s`.
   - `npm run build:electron:dev` and `npx svelte-check` report `0` errors.


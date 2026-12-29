---
description: Rules for Electron UtilityProcess STT workers, pause/stop sessionToken locking, custom freeshow-ai:// protocol, Vite, and postBuild asset packaging
---

# Electron Workers, Protocol & Packaging Rules

- **Pause/Stop State & IPC Safety:**
  - `pause()` / `stop()` must mute mic + suspend `AudioContext` on renderer (`0 ms`) AND advance monotonic `sessionToken` on both renderer and `SpeechToTextManager`.
  - Flushing workers (`tsttWorker.ts`, `live.js` `pump()`) must **never** emit `{ state: "listening" }` or trailing partials once paused or stopped.
  - Drive `0xShug0/audio.cpp` `/v1/audio/transcriptions/live/details` from Electron main Node `http.request` (not browser `fetch()`).

- **Production Build, Vite & TypeScript Constraints:**
  - `scripts/postBuild.js` (`copyPublicFolderAndMinify`) MUST copy `.mjs`, `.wasm`, `.onnx`, `.ort`, `.bin`, `.data`, and `.tflite` assets verbatim alongside static assets so packaged installers never 404.
  - Dynamic imports referencing `freeshow-ai://bin/...` must use `new Function("u", "return import(u)")` to avoid Vite static analysis crashes, and `aiProtocol.ts` must map `.tflite` and `.ort` MIME types + CORP/COOP compatibility headers for threaded WASM.
  - Keep FreeShow's rich-text editor pinned to **Tiptap v2 (`@tiptap/core@^2.27.3` + `@tiptap/pm@^2.7.0`)** while the repo runs `typescript@^4.9.5` (Tiptap v3 introduces incompatible TS 5.0+ types).
  - Verify `Content-Length` + integrity checks in `DownloadManager.ts`, and keep Cloud API keys strictly in `ACCESS.secrets.aiProviders` via `aiKeys.ts`.


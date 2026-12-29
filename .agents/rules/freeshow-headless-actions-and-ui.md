---
description: Standards for non-navigating Scripture/Show projection, Brain Category/Project/Show creation, Settings Smart tabs, Tiptap Notes, and Detection Queue
---

# Headless FreeShow Actions & Smart UI Rules

- **Stay-in-Place Display & Undoable Brain Creation:**
  - Never call `activePage.set("show")` or `activeDrawerTab.set("scripture")` during AI Scripture projection unless `$ai.stt.navigateOnScripture === true`; project via `displayScriptureHeadless()`.
  - Implement AI `CREATE_CATEGORY`, `CREATE_PROJECT`, and `CREATE_SHOW` through native `history()` updaters and `ShowObj` using `location.page = $ai.stt.navigateOnShowCreate ? "show" : "none"`.

- **Clean UX & Zero UI Slop:**
  - Keep `Settings -> Smart` split cleanly into **`Configuration`** and **`Models`** tabs matching `Settings.svelte` `<div class="tabs">`; auto-redirect cleanly to `Models` when an uninstalled model is selected.
  - Keep `Smart Monitor` focused on quick toggles (`Auto Present`, `Detect Points`, `Stay on Page`, `Language`, live installed `Bible` selector) and `$aiScene` status — never duplicate `Activity Timeline`.
  - Keep **Summary Notes** editable in **Tiptap v2** (Google-Meet Study format) with document-header **Copy Note (Text/Image)** and Selection **Copy (Text/Image) / Send to Detection Queue** only — never repeat Copy buttons beside every heading or paragraph.
  - Run **Detection Queue** sermon points through the **5-Rule Sermon Polisher & Scripture Enricher** (`All | Scriptures | Points`).


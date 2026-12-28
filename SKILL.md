---
name: unslop-ui
description: >-
  Find and fix 30 AI-generated UI habits using headless browser screenshots,
  loading strips, interactive checks, and a two-pass review. Use when the user
  asks to unslop, de-slop, clean up, review, or polish a web UI, or when building
  new UI that should not look generated. Not for backend work or inventing a new
  visual brand.
---

# Unslop UI

Thirty rules for removing AI-generated UI habits, run as a loop: **screenshot, judge, fix, delete more, screenshot again.** Most fixes remove things. Keep the same product with less in the way; do not redesign it.

`<skill>` below is the folder holding this file.

## Modes

- **Fix** *(default)*: Run all 5 steps.
- **Review**: Run steps 1 to 3, report findings, edit nothing.
- **Build**: Read [references/real-app-patterns.md](references/real-app-patterns.md), build with the 30 rules in mind, then run steps 2 to 5.

## The 30 Rules

**Seen by:** `scanner` = measured reliably, `both` = catches candidates and misses some, `you` = judge by eye. Open [references/rules.md](references/rules.md) for exceptions ("leave it when") and fix notes, [references/real-app-patterns.md](references/real-app-patterns.md) for #9, and [references/loading-and-stability.md](references/loading-and-stability.md) for #7, #10, and #15.

**Words & numbers**

| # | Rule | What gives it away | Fix | Seen by |
| :-: | :--- | :--- | :--- | :--- |
| 2 | Delete extra text | Helper lines restating headings, labels, or buttons | Keep only costs, limits, formats, or irreversible warnings | you |
| 4 | Write plain copy | Slogans as titles, cheers as buttons ("Let's go!"), `!` | Literal nouns for titles, concrete verb + object buttons | you |
| 14 | No eyebrow labels | Uppercase or pill kicker above headings | Delete it; move real facts below the heading | scanner |
| 16 | Buttons name the action | Generic Submit, OK, Confirm, Proceed | Name the exact verb + object ("Send invite", "Archive class") | scanner |
| 18 | Avoid unusual characters | `¶`, `§`, unneeded `—`, `…`, quotes around control names | Plain commas and periods | scanner |
| 19 | Don't invent numbers | Unsourced claims ("10,000+ users", "99.9%", "10x") | Delete; replace with real product data or nothing | you |
| 23 | One date & number format | Mixed dates or currencies in one column | Single `Intl` formatter per type, right-aligned `tabular-nums` | scanner |
| 27 | Delete AI words | Seamlessly, effortless, unlock, supercharge, elevate | Delete filler words; say what the feature does | scanner |

**Structure**

| # | Rule | What gives it away | Fix | Seen by |
| :-: | :--- | :--- | :--- | :--- |
| 3 | Never nest modals | Dialog opening another dialog (`depth > 1`) | Inline combobox, footer confirm swap, step view, or page | scanner |
| 5 | Critique, then delete more | Greetings, unused stat tiles, tiny-list filters, repeated row meta | Run two deletion passes with fresh screenshots between them | you |
| 9 | Study real apps | Backwards layout (e.g., Total far above Place order) | Match patterns shared by 3 real apps of the same kind | you |
| 20 | Reuse components | Switch + checkbox + dropdown for sibling on/off rows | One shared control component per choice type | both |
| 26 | One primary button | Multiple solid high-contrast buttons per view | Keep one primary button; demote others to secondary | scanner |
| 28 | Use fewer borders | Boxes inside boxes, bordered read-only values | Strip from inside out; separate with space and weight | scanner |
| 29 | Same width on every page | Content column jumps width across tabs or routes | Set max-width and padding once in the shared layout | scanner (`pages`) |
| 30 | Align everything exactly | Headings, labels, inputs, buttons off by 2 to 16px | Align via parent container; match field heights and edges | both |

**Decoration**

| # | Rule | What gives it away | Fix | Seen by |
| :-: | :--- | :--- | :--- | :--- |
| 1 | No colored left borders | Colored `border-left` or accent stripe on cards or rows | Delete decorative stripes; separate with space or neutral surface | scanner |
| 6 | Badges are for exceptions | Status pills on normal rows (Delivered, On time, Active) | Normal states as muted text; badges only for problems | scanner |
| 11 | No glows or gradients | Purple/pink gradients, gradient text, colored glow shadows | Flat neutral surfaces, solid primary button, neutral shadows | scanner |
| 12 | Emoji are not icons | OS emoji in nav, headings, or lists | Uniform monochrome inline SVG icons (or none) | scanner |
| 13 | No fake live dots | Pulsing green dots on headers or scheduled items | Show a live dot only on items genuinely active right now | both |
| 17 | Use fewer font sizes | 5 to 7 arbitrary sizes on one view, or 15px next to 16px | Stick to 3 or 4 sizes; use weight and muted ink | scanner |
| 21 | Don't draw your photos | Inline SVG hills/suns or gradients standing in for photos | Use real project/licensed photos or a plain gray tile | both |
| 22 | Never use sparkles | `✨` or 4-point star SVGs on AI buttons | Delete the star; let the plain action label stand alone | scanner |
| 24 | Color only for meaning | Arbitrary rainbow icon tiles, subtitles, and pills | Gray default, one accent, semantic red/amber for urgency | both |

**Behavior & loading**

| # | Rule | What gives it away | Fix | Seen by |
| :-: | :--- | :--- | :--- | :--- |
| 7 | No layout shift | Late images or banners shoving buttons down | Reserve `width`/`height` or `aspect-ratio`; target `CLS = 0` | scanner |
| 8 | Make full row clickable | Tiny trailing "View" link while the row is dead | Stretch row link over full row (`›` chevron); keep inner buttons above | scanner |
| 10 | Use one skeleton | Cascading skeletons or false "No items yet" flash | Keep loading/error/empty/ready separate; one matched skeleton | scanner |
| 15 | Fix your scrollbar | Wide bar shoves content left when overflow starts | `scrollbar-gutter: stable` + `scrollbar-width: thin` | scanner |
| 25 | Highlight rows on hover | Clickable rows show no feedback under pointer | Full-row `:hover` background tint + `:focus-visible` style | scanner |

## Workflow

### 1. Set up
- Find the target URL, running dev server route, or local HTML file. Check `assets/` or `photos/` for real photos (#21).
- Read `DESIGN.md`, `PRODUCT.md`, tokens, and shared components if present; reuse them rather than inventing styles.
- Check `git status`. If there is no version control, ask before deleting working features.
- List the states to check: loaded, loading, empty, error, open dialogs (#3), expanded scroll areas (#15), and sibling tabs/pages (#29).

### 2. Screenshot it
Needs Node 22+ and Chrome, Chromium, Edge, Brave, or Firefox (zero npm installs):

```bash
# Desktop + mobile clean/marked screenshots, loading strip, and report
node <skill>/scripts/unslop.mjs scan <url-or-file> --out .unslop/before

# Interactive state (dialogs, expanded lists, in-app navigation)
node <skill>/scripts/unslop.mjs scan <url> --do "click:#new;click:#assign" --out .unslop/before-dialog

# Multi-page or multi-tab width comparison (#29)
node <skill>/scripts/unslop.mjs pages <url1> <url2> --out .unslop/before-pages
node <skill>/scripts/unslop.mjs pages <url> --tabs ".tab-btn" --out .unslop/before-tabs
```

Steps for `--do`: `click:<css>`, `text:<label>`, `type:<css>=<val>`, `hover:<css>`, `press:<key>`, `wait:<ms>` (separated by `;`). Never step through live actions that send, pay, delete, or publish. Use `--browser firefox` (or `chrome` / a binary path) to pick a specific browser, `--viewport 1440x900` on slow pages, or `--delay 0` for quick static re-checks. For signed-in pages, start Chrome or Firefox with `--remote-debugging-port=9222` and pass `--cdp http://127.0.0.1:9222`.

If the script cannot run, take desktop, mobile, and throttled-load screenshots via Chrome DevTools MCP, Playwright, or `impeccable shot`. If nothing can take screenshots, work from source and say plainly that visual checks were not run.

### 3. Look at the pictures first
Open the clean screenshots (`*-clean.png`) and `*-load.png` *before* reading `report.md` and `*-marked.png` (solid box = measured, dashed = needs judgement):
1. Write one sentence for the screen's main job; judge every deletion against it.
2. Check mobile screenshots for wrapped labels, overflow, and pushed-down buttons.
3. Read the headings and buttons list at the end of `report.md` out of context (#4, #16).
4. Check what the scanner cannot judge: photo honesty (#21), color meaning (#24), component consistency (#20), icon/text centering (#30), number sources (#19), and dead buttons with no handler (list them; do not silently delete or invent handlers).
5. Check all 30 rules and trace each issue to its source component (fix a shared card once, then check other pages that use it). "Nothing found" is valid; never invent findings to fill a rule.
6. Ask once before deleting a working feature someone may rely on (filters, exports, real metrics, legal text). Exception: unsourced vanity numbers (#19) are removed immediately and listed.

### 4. Fix in order
Fix structure before polish so you do not style elements you will delete:
1. **Place & parts:** #9, #3, #20, #29
2. **Remove clutter:** #2, #14, #19, #6, #13, #22, #12
3. **Calm visual noise:** #28, #11, #1, #24, #26, #17
4. **Rewrite copy & formats:** #4, #27, #16, #18, #23
5. **Photos & rows:** #21, #8, #25
6. **Loading & scrollbars:** #7, #10, #15
7. **Alignment:** #30
8. **Second pass (#5):** Take fresh screenshots, inspect with fresh eyes, and delete the second layer of clutter (filters over short lists, repeated row details, leftover chrome).

While editing: remove root markup and styles (never `display: none`), close gaps cleanly, preserve working behavior, routes, keyboard/focus accessibility, and contrast, never trade one tell for another, and never invent numbers, quotes, or fake photos.

### 5. Verify & report
Re-run `scan` (same states and viewports), `pages` if applicable, and `compare`:

```bash
node <skill>/scripts/unslop.mjs scan <url-or-file> --out .unslop/after
node <skill>/scripts/unslop.mjs compare .unslop/before .unslop/after
```

**Done when:** Open `*-compare.png`, `*-clean.png`, and `*-load.png`. Confirm 0 measured findings at desktop and mobile, `CLS < 0.01` (target `0`), `maxModalDepth <= 1`, at most 1 shape-matched skeleton with zero false empty flash (and real empty state still works when empty), row hover highlight verified, shared column width across tabs/pages, main flow clicked through with zero page JS errors, and passing project lint/typecheck/tests.

**Keep the report short:** 1-sentence summary, compare image path, fixes by rule + file, **deleted items list**, intentional keeps with reasons, and open questions. Add `.unslop/` to `.gitignore` if missing; do not commit it.

## What Stays

- **Never delete:** Error and recovery messages, irreversible warnings or costs, legal/privacy/safety copy, non-obvious format rules, screen-reader labels and alt text, visible edges of fields/buttons and focus rings, active recording/call/screen-share indicators, or user-written content (messages, reviews, user emoji).
- **When rules conflict:** User request > project design system (`DESIGN.md`, real brand colors) > these rules. On marketing pages, #2, #4, #5, and #17 are looser; in articles/docs, #2, #18, and #27 apply to UI chrome only. **#19 (no invented numbers) is never looser.**
- **With Impeccable:** If [Impeccable](https://impeccable.style) is installed, read `PRODUCT.md`/`DESIGN.md`, optionally include `npx impeccable detect` findings, and run `/impeccable polish` after verification. Do not install it without asking.

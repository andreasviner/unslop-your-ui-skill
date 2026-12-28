---
name: unslop-ui
description: >-
  Find and fix 40 AI-generated UI habits using headless Chrome screenshots,
  loading strips, interactive checks, and a two-pass review. Use when the user
  asks to unslop, de-slop, clean up, review, or polish a web UI, or when building
  new UI that should not look generated. Not for backend work or inventing a new
  visual brand.
---

# Unslop UI

Forty rules for removing AI-generated UI habits, run as a loop: **screenshot, judge, fix, delete more, screenshot again.** Most fixes remove things. Keep the same product with less in the way; do not redesign it.

`<skill>` below is the folder holding this file.

## Modes

- **`unslop`** *(default)*: Run steps 1 to 5.
- **`unslop review`**: Apply **one visual change at a time**, capture a before/after screenshot for each single change, open the local review page so the user can Accept, Decline, or add a Note to each change one by one, then revert declined items and apply notes (step 6).
- **`unslop audit`**: Run steps 1 to 3, report findings, edit nothing.
- **`unslop build`**: Read [references/real-app-patterns.md](references/real-app-patterns.md), build with the 40 rules in mind, then run steps 2 to 5.

## The 40 Rules

**Seen by:** `scanner` = measured reliably, `both` = catches candidates and misses some, `you` = judge by eye. Open [references/rules.md](references/rules.md) for exceptions ("leave it when") and fix notes, [references/real-app-patterns.md](references/real-app-patterns.md) for #9, and [references/loading-and-stability.md](references/loading-and-stability.md) for #7, #10, #15, and #38.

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
| 33 | Say what went wrong | "Oops! Something went wrong" + dead-end "Try again" | State exact cause, mark the source, match button to recovery | both |
| 36 | Use words customers know | Internal IDs, ALL-CAPS enums, stiff verbs ("Initiate") | Use plain customer words; map code values through a lookup | you |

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
| 31 | Make it feel like one app | Titles, rows, buttons, and clock vary across screens | Reuse shared header, row, button, and time formats everywhere | scanner (`pages`) |
| 34 | Line up your numbers | Stacked amounts left-aligned or with uneven digit widths | Right-align numeric columns + totals with `tabular-nums` | scanner |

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
| 35 | No arrows on buttons | Trailing `→` on buttons ("Book now →") | Remove button arrows; external links use plain link + `↗` | scanner |
| 37 | No grid backgrounds | Graph-paper lines or dot patterns behind heroes or cards | Delete decorative grid/dot layers and use a flat surface | scanner |
| 39 | Number only real steps | `01`, `02`, `03` on unordered features or benefits | Remove fake numbers; keep `1, 2, 3` only for ordered steps | both |
| 40 | Match nested corners | Square photo or pill button inside a very round card | Match inner radius to `outer radius - space` | scanner |

**Behavior & loading**

| # | Rule | What gives it away | Fix | Seen by |
| :-: | :--- | :--- | :--- | :--- |
| 7 | No layout shift | Late images or banners shoving buttons down | Reserve `width`/`height` or `aspect-ratio`; target `CLS = 0` | scanner |
| 8 | Make full row clickable | Tiny trailing "View" link while the row is dead | Stretch row link over full row (`›` chevron); keep inner buttons above | scanner |
| 10 | Use one skeleton | Cascading skeletons or false "No items yet" flash | Keep loading/error/empty/ready separate; one matched skeleton | scanner |
| 15 | Fix your scrollbar | Wide bar shoves content left when overflow starts | `scrollbar-gutter: stable` + `scrollbar-width: thin` | scanner |
| 25 | Highlight rows on hover | Clickable rows show no feedback under pointer | Full-row `:hover` background tint + `:focus-visible` style | scanner |
| 32 | No toast for the obvious | "Success!" popup after flipping a visible toggle | Delete obvious toasts; keep failure handling, Undo, or remote results | scanner (`--do`) |
| 38 | Stop fading everything in | Blank page sections until you scroll down to them | Render static content at `opacity: 1` from the start | scanner (1st load) |

## Workflow

### 1. Set up
- Find the target URL, running dev server route, or local HTML file. Check `assets/` or `photos/` for real photos (#21).
- Read `DESIGN.md`, `PRODUCT.md`, tokens, and shared components if present; reuse them rather than inventing styles.
- Check `git status`. If there is no version control, ask before deleting working features.
- List the states to check: loaded, loading, empty, error (#33, using test data), toggles/saves (#32), open dialogs (#3), expanded scroll areas (#15), and sibling tabs/pages (#29, #31).

### 2. Screenshot it
Needs Node 22+ and Chrome, Chromium, or Edge (zero npm installs):

```bash
# Desktop + mobile clean/marked screenshots, loading strip, scroll check (#38), and report
node <skill>/scripts/unslop.mjs scan <url-or-file> --out .unslop/before

# Interactive state (dialogs #3, scrollbars #15, toggles/toasts #32, errors #33)
node <skill>/scripts/unslop.mjs scan <url> --do "click:#new;click:#assign" --out .unslop/before-dialog

# Multi-page or multi-tab width (#29) and app-cohesion (#31) comparison
node <skill>/scripts/unslop.mjs pages <url1> <url2> --out .unslop/before-pages
node <skill>/scripts/unslop.mjs pages <url> --tabs ".tab-btn" --out .unslop/before-tabs
```

Steps for `--do`: `click:<css>`, `text:<label>`, `type:<css>=<val>`, `hover:<css>`, `press:<key>`, `wait:<ms>` (separated by `;`). Never step through live actions that send, pay, delete, or publish. With `--do`, toasts (#32) are captured even if they auto-dismiss; scroll fade-ins (#38) are only checked on a fresh load without `--do`. Use `--viewport 1440x900` on slow pages or `--delay 0` for quick static re-checks. For signed-in pages, start Chrome with `--remote-debugging-port=9222` and pass `--cdp http://127.0.0.1:9222`.

If the script cannot run, take desktop, mobile, and throttled-load screenshots via Chrome DevTools MCP, Playwright, or `impeccable shot`. If nothing can take screenshots, work from source and say plainly that visual checks were not run.

### 3. Look at the pictures first
Open the clean screenshots (`*-clean.png`) and `*-load.png` *before* reading `report.md` and `*-marked.png` (solid box = measured, dashed = needs judgement):
1. Write one sentence for the screen's main job; judge every deletion against it.
2. Check `*-load.png` for layout jumps (#7), extra skeletons (#10), or staggered fade-ins (#38), and check mobile shots for wrapped labels or overflow.
3. Read the headings and buttons list at the end of `report.md` out of context (#4, #16, #36).
4. Check what the scanner cannot judge: photo honesty (#21), color meaning (#24), component consistency (#20), icon/text centering (#30), number sources (#19), whether numbered items fail the swap test (#39), and dead buttons with no handler (list them; do not silently delete or invent handlers).
5. Check all 40 rules and trace each issue to its source component (fix a shared card or header once, then check other pages that use it). "Nothing found" is valid; never invent findings to fill a rule.
6. Ask once before deleting a working feature someone may rely on (filters, exports, real metrics, legal text). Exception: unsourced vanity numbers (#19) are removed immediately and listed.

### 4. Fix in order
Fix structure before polish so you do not style elements you will delete:
1. **Place & parts:** #9, #3, #20, #29, #31
2. **Remove clutter:** #2, #14, #19, #39, #6, #13, #22, #12, #35, #37, #38, #32 *(before removing a toast, make sure failures still show)*
3. **Calm visual noise:** #28, #11, #1, #24, #26, #17
4. **Rewrite copy & formats:** #4, #27, #36, #16, #33, #18, #23
5. **Photos & rows:** #21, #8, #25
6. **Loading & scrollbars:** #7, #10, #15
7. **Numbers, corners & alignment:** #34, #40, #30
8. **Second pass (#5):** Take fresh screenshots, inspect with fresh eyes, and delete the second layer of clutter (filters over short lists, repeated row details, leftover chrome).

While editing: remove root markup and styles (never `display: none`), close gaps cleanly, preserve working behavior, routes, keyboard/focus accessibility, and contrast, never trade one tell for another, and never invent numbers, reasons, quotes, or fake photos.

### 5. Verify & report
Re-run `scan` (same states and viewports), `pages` if applicable, and `compare`:

```bash
node <skill>/scripts/unslop.mjs scan <url-or-file> --out .unslop/after
node <skill>/scripts/unslop.mjs compare .unslop/before .unslop/after
```

**Done when:** Open `*-compare.png`, `*-clean.png`, and `*-load.png`. Confirm 0 measured findings at desktop and mobile, `CLS < 0.01` (target `0`), `maxModalDepth <= 1`, at most 1 shape-matched skeleton with zero false empty flash (and real empty state works when empty), row hover highlight verified, no obvious-action toasts (#32), specific error recovery (#33), right-aligned tabular numbers (#34), zero scroll fade-ins (#38), matching nested corners (#40), consistent width and shared look across `pages` (#29, #31), main flow clicked through with zero page JS errors, and passing project lint/typecheck/tests.

**Keep the report short:** 1-sentence summary, compare image path, fixes by rule + file, **deleted items list**, intentional keeps with reasons, and open questions. Add `.unslop/` to `.gitignore` if missing; do not commit it.

### 6. One-change-at-a-time review (`unslop review` mode)
Never bundle 20 edits into one before/after image. Make **one isolated visual change per card** so the user sees immediately what changed:
1. Take the baseline screenshot into `.unslop/s00` (step 2).
2. For each individual visual fix (one rule / one clear change at a time):
   - Apply only that single fix in source.
   - Capture the updated page into `.unslop/s01`, `.unslop/s02`, ... using `--delay 0 --viewport 1440x900` for fast static captures (include `390x844` or `--delay 900` when the change affects mobile or loading).
   - Record an entry in `.unslop/review.json` where `before` is the previous step folder and `after` is the new step folder. Keep `title` to **3 to 7 plain words** (no paragraphs or multi-sentence summaries):
     ```json
     {
       "target": "http://localhost:3000",
       "changes": [
         { "id": "1", "rule": 14, "title": "Remove eyebrow label", "file": "src/Hero.tsx", "before": "s00", "after": "s01" },
         { "id": "2", "rule": 1, "title": "Remove colored left borders", "file": "src/Orders.tsx", "before": "s01", "after": "s02" }
       ]
     }
     ```
   - Track how to revert each single change cleanly (e.g., separate local commits or saved diffs per step).
3. Launch the review deck:
   ```bash
   node <skill>/scripts/unslop.mjs review .unslop/review.json
   ```
   The page shows **one change at a time** (auto-cropped to the exact changed region, with `Focused` / `Full page` / `Slider` toggles, minimal text, and `Accept` / `Decline` / `Note` controls + `A`/`D`/`N` shortcuts). Pass `--static` if no local browser can connect.
4. When the user finishes, read `.unslop/review-decisions.json`, keep **Accepted** items, cleanly revert every **Declined** item, apply every **Note**, and run a final desktop + mobile `scan` to verify.

## What Stays

- **Never delete:** Error and recovery messages, the only sign that something worked or failed, numbers on real ordered steps, irreversible warnings or costs, legal/privacy/safety copy, non-obvious format rules, screen-reader labels and alt text, visible edges of fields/buttons and focus rings, active recording/call/screen-share indicators, or user-written content (messages, reviews, user emoji).
- **When rules conflict:** User request > project design system (`DESIGN.md`, real brand colors) > these rules. On marketing pages, #2, #4, #5, and #17 are looser. If customers are domain experts, their terms are the plain words (#36). Sign-in and fraud errors stay vague on purpose (#33). In articles/docs, #2, #18, #27, and #36 apply to UI chrome only. **#19 (no invented numbers) is never looser.**
- **With Impeccable:** If [Impeccable](https://impeccable.style) is installed, read `PRODUCT.md`/`DESIGN.md`, optionally include `npx impeccable detect` findings, and run `/impeccable polish` after verification. Do not install it without asking.

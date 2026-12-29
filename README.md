# Unslop Your UI

Paste this into your coding agent to set it up:

```text
Set up the unslop-ui skill from https://github.com/andreasviner/unslop-your-ui-skill for me, then use it to unslop my UI.
```

A 40-rule skill and headless Chrome scanner for cleaning up AI-generated UI, based on [@gkurttech](https://x.com/gkurttech)'s 4-part *"How to unslop your UI"* series.

## Install

```bash
npx skills add andreasviner/unslop-your-ui-skill
```

Or clone this repo into your agent's skills folder (`.agents/skills/unslop-ui`, `.claude/skills/unslop-ui`, or `.cursor/skills/unslop-ui`).

## Modes

Ask your agent to run any of these:

| Mode | What it does |
| :--- | :--- |
| **`unslop`** *(default)* | Screenshot the UI, fix all 40 rules in order, run a second pass to delete more, and verify before/after. |
| **`unslop review`** | Apply one visual change at a time, then open a live-updating HTML review server with **PC / Phone** toggle and **HTML diff** view. Declining an earlier change removes it live from all later previews, and finishing keeps accepted changes and reverts declined ones automatically. |
| **`unslop audit`** | Screenshot and report findings across all 40 rules without editing any files. |
| **`unslop build`** | Build new UI following real-app patterns and all 40 rules, then screenshot and verify it. |

## Scanner CLI

Run the scanner directly (needs Node 22+ and Chrome, Chromium, or Edge):

```bash
node scripts/unslop.mjs scan http://localhost:3000 --out .unslop/before
node scripts/unslop.mjs pages http://localhost:3000 --tabs ".tab-btn"
node scripts/unslop.mjs compare .unslop/before .unslop/after
node scripts/unslop.mjs diff examples/01-before.html examples/01-after.html

# Live-updating review session (PC / Phone toggle + live HTML + patch replay)
node scripts/unslop.mjs review init http://localhost:3000
node scripts/unslop.mjs review step --rule 14 --title "Remove eyebrow label"
node scripts/unslop.mjs review serve
```

## What's Inside

- [`SKILL.md`](./SKILL.md): All 40 rules, modes, fix order, workflow, and what stays.
- [`references/`](./references/rules.md): Exceptions per rule (`rules.md`), real-app layouts (`real-app-patterns.md`), and loading/CLS/scrollbar/motion fixes (`loading-and-stability.md`).
- [`scripts/`](./scripts/unslop.mjs): Headless Chrome scanner (`unslop.mjs`, `detect.js`), HTML snapshot & diff engine (`snapshot.mjs`), 3-way patch replay (`patches.mjs`, `session.mjs`), live review server (`review.mjs`), and test suite (`test.mjs`, `test-review.mjs`).
- [`examples/`](./examples/): Small before/after HTML examples for all 40 rules.
- [`.dev/`](./.dev/README.md): The three original AI-generated skill drafts that were merged to build this repo.

## Contributing

All open-source contributions are welcome: bug fixes, better checks, clearer rules, and new examples. Run the test suite before opening a PR:

```bash
node scripts/test.mjs
```

## Credits

- Original 4-part *"How to unslop your UI"* series and UI examples by **[@gkurttech](https://x.com/gkurttech)** (also on [LinkedIn](https://lnkd.in/p/e-SdbCZ9)).
- Workflow inspired by [Impeccable](https://impeccable.style).
- Public-domain and CC0 example photos credited in [`examples/photos/CREDITS.md`](./examples/photos/CREDITS.md).

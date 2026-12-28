# Unslop Your UI

Copy and paste this into any LLM to use the skill:

```text
Read SKILL.md from https://github.com/andreasviner/unslop-your-ui-skill and follow it to unslop my UI at <URL or path>. Take desktop and mobile screenshots, fix all 30 rules in order, do a second pass to delete more, and compare before and after.
```

A 30-rule skill and zero-dependency browser scanner (Chrome, Chromium, Edge, Brave, or Firefox) for cleaning up AI-generated UI, based on [@gkurttech](https://x.com/gkurttech)'s 3-part *"How to unslop your UI"* series.

![Before and after comparison of an Invoices screen: 17 rules flagged on the AI-generated version versus 0 findings after unslopping](./.github/preview.png)

## Quick Start

Clone into your agent's skills directory (`.agents/skills/unslop-ui`, `.claude/skills/unslop-ui`, or `.cursor/skills/unslop-ui`):

```bash
git clone https://github.com/andreasviner/unslop-your-ui-skill.git .agents/skills/unslop-ui
```

Or run the scanner directly (needs Node 22+ and Chrome, Chromium, Edge, Brave, or Firefox):

```bash
node scripts/unslop.mjs scan http://localhost:3000 --out .unslop/before
node scripts/unslop.mjs pages http://localhost:3000 --tabs ".tab-btn"
node scripts/unslop.mjs compare .unslop/before .unslop/after
```

It auto-detects an installed browser, or pass `--browser firefox` (or `--browser chrome` / a binary path).

## What's Inside

- [`SKILL.md`](./SKILL.md): The 30 rules, fix order, workflow, and what not to delete.
- [`references/`](./references/): Exceptions per rule ([`rules.md`](./references/rules.md)), real-app layouts ([`real-app-patterns.md`](./references/real-app-patterns.md)), and loading/CLS/scrollbar fixes ([`loading-and-stability.md`](./references/loading-and-stability.md)).
- [`scripts/`](./scripts/): Headless browser scanner ([`unslop.mjs`](./scripts/unslop.mjs), [`detect.js`](./scripts/detect.js)) and test suite ([`test.mjs`](./scripts/test.mjs)).
- [`examples/`](./examples/): Small before/after HTML examples for all 30 rules.

## Contributing

All open-source contributions are welcome: bug fixes, better checks, clearer rules, and new examples. Run the test suite before opening a PR:

```bash
node scripts/test.mjs                   # default browser
node scripts/test.mjs --browser firefox # Firefox (WebDriver BiDi)
```

## Credits

- Original 3-part *"How to unslop your UI"* series and UI examples by **[@gkurttech](https://x.com/gkurttech)**.
- Workflow inspired by [Impeccable](https://impeccable.style).
- Public-domain and CC0 example photos credited in [`examples/photos/CREDITS.md`](./examples/photos/CREDITS.md).

## License

[MIT](./LICENSE)

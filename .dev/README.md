# How This Skill Was Developed

This folder keeps the three separate drafts that were merged into the final root skill, for anyone curious about how it was built.

## Process

1. Each part of the 4-part UI cleanup series (40 rules total) was given to three independent AI runs:
   - Two runs using **Gemini Neon Extra High** (`skill1/`, `skill3/`)
   - One run using **Claude Opus 5.6** (`skill2/`)
2. Each run wrote its own `SKILL.md`, reference docs, headless Chrome scanner, and test fixtures.
3. The root skill merges the best parts of all three into one short, zero-dependency skill:
   - Plain writing, fix order, exceptions, core CDP scanner (`scan`, `pages`, `compare`, `--do`, `--cdp`), and compact before/after examples from `skill2/`.
   - Concise grouped references, `--tabs` auto-tab comparison, Linux `--no-sandbox` / `CHROME_BIN` support, custom sparkle SVG and `.skel` checks, and runtime page-error reporting from `skill1/` and `skill3/`.

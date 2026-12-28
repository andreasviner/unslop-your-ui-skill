# 30-Rule Reference

Action and exception for every rule, plus fix notes. See [real-app-patterns.md](real-app-patterns.md) for #9 and [loading-and-stability.md](loading-and-stability.md) for #7, #10, and #15.

## Quick Reference

| # | Rule | Do this | Leave it when |
| :-: | :--- | :--- | :--- |
| 1 | No colored left borders | Delete the colored bar and the prop/class that sets it | Blockquote, code diff gutter, or active nav indicator |
| 2 | Delete extra text | Cut copy that restates the heading, label, or button | States a cost, consequence, limit, or non-obvious format |
| 3 | Never nest modals | Move inner flow into inline combobox, footer confirm swap, step view, or page | OS/payment dialogs (file picker, 3DS, passkey) |
| 4 | Write plain copy | Literal nouns for titles; verb + object for buttons; drop `!` | Concrete marketing headline |
| 5 | Critique, then delete more | Pass 1: greetings, unused stat tiles. Pass 2: tiny-list filters, repeated row meta | Someone acts on it on this screen |
| 6 | Badges are for exceptions | Normal states become muted text; keep badges only for problems | View exists to compare statuses or categories |
| 7 | No layout shift | Reserve `width`/`height` or `aspect-ratio`; target `CLS = 0` | Movement directly follows a user click (accordion, expand) |
| 8 | Full row clickable | Stretch primary link over full row (`›` chevron); inner actions sit above (`z-index`) | Row opens nothing, or each row has distinct standalone actions |
| 9 | Study real apps | Match patterns shared by 3 real apps of the same kind | Difference is intentional product design or user-requested |
| 10 | Use one skeleton | Keep loading/error/empty/ready separate; 1 shape-matched skeleton; no false empty flash | Data arrives in <200ms (show nothing) or >10s (real progress) |
| 11 | No glows or gradients | Flat surfaces, solid primary button, neutral shadows; re-check text contrast | Dark scrim under text on a photo, or real brand gradient |
| 12 | Emoji are not icons | Replace UI emoji with uniform monochrome SVG icons (`18-20px`, `1.5-1.75px` stroke) | User-written content or reactions |
| 13 | No fake live dots | Show dot only when live data confirms active right now, next to wording | Recording, active call, or screen-share indicators always stay |
| 14 | No eyebrow labels | Delete uppercase or pill kicker above headings; move real facts below | Breadcrumbs, categories, or "Step 2 of 4" |
| 15 | Fix your scrollbar | `scrollbar-gutter: stable` + `scrollbar-width: thin` + `scrollbar-color` | Touch devices without classic scrollbars |
| 16 | Buttons name the action | Concrete verb + object taken from what the handler does; icon buttons need `aria-label` | Cancel, Close, or Next in a clear sequence |
| 17 | Use fewer font sizes | 3 or 4 sizes per view; show hierarchy with weight and muted ink | Articles or landing pages (up to 5) |
| 18 | Avoid unusual characters | Plain periods and commas; drop `¶`, `§`, unneeded `—`, `…`, control quotes | Symbol carries literal meaning (legal citation, code) |
| 19 | Don't invent numbers | Trace every stat; remove unsourced claims immediately and list them | Calculated from real verified data |
| 20 | Reuse components | One shared control for sibling choices of the same type; keep stored values the same | Difference carries meaning (e.g., "Accept terms" checkbox) |
| 21 | Don't draw your photos | Use real project/licensed photo (`object-fit: cover`) or plain gray tile | Explanatory diagram, chart, map, logo, or brand art |
| 22 | Never use sparkles | Delete `✨` and 4-point star SVGs; name the action plainly | Plain-text note ("Written by AI") |
| 23 | One date & number format | Single `Intl` date formatter + currency formatter; right-aligned `tabular-nums` | Machine logs, exports, or multi-currency ISO codes |
| 24 | Color only for meaning | Gray default, 1 accent, red/amber strictly for problems or urgency | Data series, charts, user-colored calendars/tags |
| 25 | Highlight rows on hover | Subtle full-row `:hover` background tint + matching `:focus-visible` ring | Non-interactive row |
| 26 | One primary button | One solid high-contrast button per view; secondary/ghost for all others | Two equal choices (both secondary) |
| 27 | Delete AI words | Strip filler words; if nothing remains, state literally what it does | Quotes, proper names, or literal technical meaning |
| 28 | Use fewer borders | Strip inside out: read-only values -> rows -> groups -> outer card | Inputs, buttons, floating dialogs, distinct grid cards |
| 29 | Same width on every page | Set `max-width` and padding once in the shared layout; align narrow forms left | Intentional full-bleed boards/maps, or standalone sign-in |
| 30 | Align everything exactly | Align via parent grid/stack (`gap`); remove one-off margins and width tweaks | Intentional nesting (replies, tree items, quotes) |

## Fix Notes

- **#3 Nested modals:** Replace pickers with an inline combobox (`role="combobox"` + `role="listbox"`); replace "Discard?" child dialogs by swapping the modal's own footer (`Keep editing` / `Discard`). Ensure `Escape` closes popover -> inline panel -> modal in order.
- **#5 Two-pass deletion:** After Pass 1 and all other fixes, take fresh screenshots and test every remaining item against four questions: *Who acts on this here? Is it already on screen? Is it identical in every row? Would anyone miss it within a week?* Check real list size (queries/pagination) before deleting a working filter; when unsure, keep and ask. Do not refill freed space.
- **#8 + #25 Interactive rows:** Wrap the row in `<a>`/`<button>` or use a stretched link (`a::after { content: ""; position: absolute; inset: 0; }`) on a `position: relative` row while giving secondary inline buttons `position: relative; z-index: 1`. Add `transition: background-color 120ms ease` on `:hover` and a visible `:focus-visible` outline.
- **#12 + #22 Icons:** Use one icon set (`fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"`). Delete every `✨` or 4-point sparkle SVG from buttons (`Summarize`, `Improve`, `Shorten`).
- **#20 Component choice:** Immediate effect on/off -> switch; saved-with-form on/off -> checkbox; 2 to 4 choices -> radio/segmented; many -> select/combobox. Share the full row component and keep stored types consistent (`true` vs `"yes"`).
- **#21 Real photos:** Search local `assets/`, `images/`, `photos/`, `public/` first. Never generate fake photos of a real place, person, or product. When no real photo exists yet, render a plain gray placeholder box in the final aspect ratio and list needed photos in the report.
- **#23 Uniform formatting:** Put `Intl.DateTimeFormat` and `Intl.NumberFormat` in one shared helper. For date-only strings (`2027-01-04`), pass `timeZone: 'UTC'` to avoid off-by-one shifts. Never invent precision (`$1.4k` -> do not fabricate `$1,400.00` without the exact value).
- **#24 + #26 Color & button restraint:** You should be able to state what every color on the screen means in 2 or 3 words, and nothing should be lost in grayscale (`Water today` states the meaning in text too). Keep one solid primary button per view.
- **#27 AI words to delete on sight:** `seamlessly`, `effortless(ly)`, `unlock`, `supercharge`, `elevate`, `game-changing`, `cutting-edge`, `revolutionize`, `next-generation`, `world-class`, `state-of-the-art`, `unleash`, `empower`, `reimagined`, `streamline`, `harness`, `holistic`, `synergy`, `delve`.
- **#28 + #30 Borders & exact alignment:** Replace nested borders with clear spacing (~8px between rows, ~12px under titles, ~28-32px between sections) and remove inner padding when removing borders so text snaps to one left edge. Keep visible edges (`>= 3:1` contrast) on form inputs and buttons. Run #30 last; make stacked fields share exact left edge, right edge, and height (`box-sizing: border-box`), center icons against text (`align-items: center`), align mixed sizes on `baseline`, and offset padded text-only buttons (`margin-left: calc(-1 * var(--btn-px))`) so labels sit on the left line.

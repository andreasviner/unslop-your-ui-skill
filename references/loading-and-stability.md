# Loading, Layout Shift & Scrollbars (Rules #7, #10, #15)

Loading and overflow bugs rarely show up in static code and are easy to miss on fast localhost connections. Verify them with `unslop.mjs scan` (which delays images/XHR/Fetch by 900ms, records `PerformanceObserver('layout-shift')`, and renders `*-load.png`).

## Rule #7: Zero Layout Shift (`CLS = 0`)

- **Images & video:** Always set intrinsic `width` and `height` attributes (with `width: 100%; height: auto`) OR wrap in a fixed `aspect-ratio` container with `object-fit: cover` and a neutral placeholder background from frame 0. Fade async images in inside that pre-sized box; never insert media above controls after first paint.
- **Late banners & async inserts:** Reserve fixed slot height from first paint or overlay as a non-shifting toast. Never push headings or buttons down after first paint.
- **Fonts:** Use system stacks or metric-adjusted fallbacks (`size-adjust`, `next/font`).
- **Interaction shifts:** Avoid hover/active borders or bold weight changes that alter box size (use transparent borders, `outline`, `box-shadow`, or color). Keep button width stable during `"Saving..."` states. Use `font-variant-numeric: tabular-nums` for changing numbers. Animate `transform`/`opacity` only.
- **Done when:** `CLS < 0.01` (`0` target) and zero `>= 8px` jumps of headings or buttons across `*-load.png`.

## Rule #10: One Shape-Matched Skeleton

Multi-phase loading flickers (`card grid -> false "No messages yet" -> text bars -> content`) happen when route, hook, and empty checks each own loading independently.

1. **One owner & four separate states:** Start data as `null` (unknown), never `[]` (known empty).
   ```tsx
   if (isPending) return <MessagesSkeleton />;       // initial load only (not isFetching refresh)
   if (isError) return <LoadError onRetry={refetch} />;
   if (data.length === 0) return <Empty>No messages yet</Empty>;
   return <MessageList messages={data} />;
   ```
2. **Match real row geometry:** Share the exact row layout classes and heights between skeleton and loaded rows (e.g., `40px` circle avatar + 2 stacked text bars + right timestamp bar) so swapping produces `CLS = 0`.
3. **Timing:** Skip the skeleton if data normally arrives within ~200ms; if shown, hold for ~300ms to avoid flash. Use one quiet pulse (none under `prefers-reduced-motion`). Check that genuine empty states (`?empty=1` or empty account) still appear *after* load finishes.

## Rule #15: Non-Shifting Thin Scrollbar

On Windows, Linux, and macOS with a mouse, an appearing native scrollbar steals 15 to 17px and pushes right-aligned prices and buttons sideways.

```css
html { scrollbar-gutter: stable; }

.scroll-list {
  overflow-y: auto;
  scrollbar-gutter: stable;                /* Reserves space before overflow starts */
  scrollbar-width: thin;
  scrollbar-color: rgba(22, 22, 21, 0.24) transparent;
}
```

- **Do not mix `scrollbar-width`/`scrollbar-color` with `::-webkit-scrollbar` on the same element** (Chrome ignores `::-webkit-scrollbar` once standard properties are set). The standard properties above work in current Chrome, Edge, Firefox, and Safari.
- Set `color-scheme: dark` on `html` for dark pages so native scrollbars and inputs match.
- Replace `100vw` with `100%` to prevent horizontal overflow from the root scrollbar.
- Never hide scrollbars (`scrollbar-width: none`) if it removes the only cue that content scrolls, and avoid unnecessary inner scroll boxes when normal page scrolling works better.
- Verify with `--do "click:#show-all"` (or `text:Show all`): zero sideways shift on desktop, zero horizontal scroll at 390px and 1440px.

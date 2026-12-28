# Real-App Patterns (Rule #9)

Users bring expectations from Stripe, Linear, Apple, Shopify, Gmail, and Notion. Do not copy one app's styling; find **what several unrelated apps have in common** and match that structure.

## Method

1. Name the screen plainly (`checkout`, `inbox`, `team settings`, `booking card`).
2. Look at 3 real products people pay for or use daily (user-named apps, sibling screens in the same product, live public pages, or HIG/Material/GOV.UK, not concept galleries).
3. Compare facts: where the total sits, field order, main button label and placement, what each row shows, loading/empty behavior, and **what real apps omit that ours includes** (feeds Rule #5).
4. Take structure only (position, order, grouping, behavior), never brand colors, fonts, or wording.
5. Be honest about sources: name only apps actually checked in this session; otherwise label agreements as general knowledge.

## Common Agreements

- **Checkout & payment:** Delivery -> date/method -> payment -> **Order total directly above (or inside) the pay button** -> full-width primary button (`Place order` / `Pay $64.00`). Show extra costs before the last step. Put `Cancel` quietly to the left of the main button.
- **Lists (orders, patients, shipments, files):** Title left + single `Add` button top-right. Each row has primary name + 1 muted detail line on the left, tabular date/amount or exception-only badge + subtle `›` chevron on the right. Full row clickable.
- **Messages & inbox:** Circular avatar left, sender + 1-line truncated preview middle, compact relative time top-right. Unread shown via weight/dot. Reply box anchored at bottom.
- **Forms & settings:** Single column, labels above fields (tight label-to-field gap, wider gap between fields), errors directly below their field. Settings: label left, control right; instant switches vs Save-button forms are not mixed on the same page; dangerous actions at the end.
- **Dialogs:** Depth `<= 1`. Action title, `Cancel` left, concrete primary verb right (`Create event`). Destructive confirmation uses danger styling and explicit verb (`Delete forever`).
- **Bookings & product cards:** Reserved media box (`aspect-ratio`) at top -> title -> unit price -> date controls -> full-width primary button -> short policy note (`Free cancellation until Feb 4`).
- **Search:** Query stays in top input; results show what matched; "No results" repeats the query and offers a way out.
- **Dashboards:** One question per view; items needing action come first; numbers include timeframe/comparison and link to their detail list.
- **Pricing:** 2 to 4 plans side by side, price largest, list differences rather than repeating identical rows, billing switch above plans.

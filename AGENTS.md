# Project instructions

## Design rules

Every UI change in this repository follows Apple's Human Interface Guidelines. The review skill and
the guideline pages are vendored at `.qoder/skills/apple-design/` (MIT, © Peilin Wu).

Before writing or changing interface code:

1. Read `.qoder/skills/apple-design/SKILL.md` and load the 3–6 `references/hig/*.md` pages that cover
   the components on screen (`accessibility.md`, `layout.md`, `typography.md`, `color.md` always).
2. Apply the tokens in `public/ui.css` — the single design system shared by the blog, the `/sheets`
   workbench and `/admin`, derived from the Noline theme (`themes/noline/style.css` only adds
   blog-specific rules on top). The HIG numbers below are already encoded there. Do not hard-code a
   new colour, radius or size in a template; add a token. Dark mode is `data-theme` on `<html>`
   (localStorage `noline-theme`), never a second stylesheet.
3. Check the accessibility floor before shipping: body text ≥ 11 px, contrast ≥ 4.5:1 for text up to
   17 px and ≥ 3:1 above that or for bold, interactive targets ≥ 28 px on pointer devices and 44 px on
   touch, visible keyboard focus, `prefers-color-scheme` and `prefers-reduced-motion` respected, and
   no meaning carried by colour alone.

Values this project uses, from `typography.md › Large (default)` and `color.md`:

| Role | Value |
| --- | --- |
| Typeface | System stack (SF Pro on macOS/iOS), SF Mono for addresses, formulas and numbers |
| Type scale | 34 / 28 / 22 / 20 / 17 / 16 / 15 / 13 / 12 / 11 px, leading 1.3–1.4 |
| Weights | 400 / 600 / 700 only; never light or thin |
| Spacing | 4 pt base: 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 |
| Radii | 6 (chips) / 10 (controls) / 14 (cards) / 18 (sheets) |
| Motion | 120–200 ms ease-out, only on state changes |

Materials stay flat: solid surfaces plus hairline separators. No frosted or translucent glass in
content (`materials.md`, `liquid-glass.md` — blur belongs to floating chrome, and this product ships
without it).

Two deliberate constraints on top of the guidelines:

- The Noline theme is the visual source of truth: blue-grey ink/paper tokens, hairline separators,
  flat cards and a per-theme configured accent, shared by every surface through `public/ui.css`.
  Keep real detail (empty-state art, micro interactions) rather than a cold minimal look.
- One deliberate deviation from the theme for the contrast floor: `--ink-text-4` is raised from `.50`
  to `.72` (light) / `.54` (dark) so the weakest text still clears 4.5:1.
- Avoid the generated-UI defaults the skill calls out: no cream-and-terracotta page, no single acid
  accent on near-black, no hairline broadsheet. One accent means "interactive"; green/amber/red mean
  status; the A1 address chip is the signature element.

## Product surface

Spreadsheet work lives on the public front-end (`/sheets`, `/sheets/:id`), not behind `/admin`.
`/admin` is only for blog content. Each sheet is `private` (owner only) or `public` (readable by
anyone without a session, rendered read-only).

## Working conventions

- TypeScript on both sides; the formula kernel in `src/sheets/formula/` is shared with the browser
  build, so nothing there may touch Node APIs.
- No new runtime dependencies beyond `hono`.
- Every change ships: commit, bump the version in `package.json`, tag, push.
- `npm run typecheck && npm run test:formula` pass locally; CI also runs `scripts/sheets-api-check.mjs`.

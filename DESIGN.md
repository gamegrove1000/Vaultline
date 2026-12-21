# Vaultline Design System

**Direction:** Luxurious, royal, technological, futuristic — inspired by a private Swiss vault or a haute-horlogerie dark website. Quiet, architectural, precise.

## Colour Tokens
- **Surfaces:** `#070706` (base void), `#0D0D0B` (elevated surface), `#141412` (recessed/interactive surface)
- **Text:** `#ECE8DF` (warm off-white), `#8A867C` (muted), `#55524B` (faint)
- **Accent:** `#C9A96A` (champagne brass — key actions, active states, hairline details only; never large background fills), `#6E5D3A` (dim brass for 1px hairline borders at low opacity)
- **Semantic:** `#B5483F` (muted deep red — danger), `#7C9A7E` (muted sage — success)

## Typography
- **Display:** `Cormorant Garamond` (weights 300, 400; large scale; generous letter-spacing)
- **Body:** `Instrument Sans` (weights 400, 500, 600)
- **Technical Data & Labels:** `Google Sans Code` (weights 400, 500; small, uppercase, wide tracking for labels, hashes, sizes, dates, counters, device status)

## Shapes, Borders & Spacing
- **Borders:** `1px solid` hairline using dim brass at low opacity (`rgba(110, 93, 58, 0.35)`)
- **Radius:** `18px` smooth curved corners (`999px` pill for status tags)
- **Shadows & Gradients:** No box-shadows (except a soft deep shadow on floating menus). No gradients except a subtle radial vignette on the page background.
- **Spacing:** `8px` scale (`8, 16, 24, 32, 48, 64, 96`) with generous negative space.
- **Icons:** Thin-line `1.25px` stroke Lucide icons at a consistent size. Never use emoji as icons.

## Strictly Banned
Purple/violet gradients, neon glows, glassmorphism/frosted glass, Inter/Roboto, emoji icons, large rounded corners, gradient borders, centred gradient hero headlines, generic shadowed card grids.

## Motion System
- **No decorative motion.** Plain `#000000` deep-black background with no drifting-points canvas, grain, vignette, border-draw, count-up numbers, button sweeps, breathing dots, or entrance staggers.
- **Feedback Motion Only:** Progress bars, a simple CSS loading spinner (`.v-spinner`), and quick `150ms` menu fades (`transition: opacity 150ms ease`).

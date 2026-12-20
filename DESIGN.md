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
- **Single Easing Curve:** `cubic-bezier(0.22, 1, 0.36, 1)` everywhere. No springs, no bounce.
- **Durations:** `200ms` (hover & micro-changes), `500ms` (panels), `900ms` (entrance reveals & border draws).
- **Page Entrance:** Elements fade in and rise `12px`, staggered by `60ms`.
- **Border Draw:** Key panels animate a `1px` brass hairline around the perimeter on first load.
- **Buttons:** On hover, a thin brass underline sweeps across underneath (`200ms`). No scaling, no shadows.
- **Count-Up Numbers:** Item counts and storage sizes count up smoothly on first appearance.
- **Status Dots:** Online status dots breathe slowly with a `3s` opacity pulse.
- **Skeletons:** Slow faint-brass shimmer on `#141412` dark surface (never grey).
- **Night Sky Canvas:** Single `<canvas>` capped at `30 fps`, paused when tab is hidden, `60` points on desktop / `25` on mobile, subtle hairline constellations, gentle desktop-only cursor repulsion, faint film grain, and radial vignette.
- **Reduced Motion:** `prefers-reduced-motion: reduce` disables all movement and renders static states immediately.

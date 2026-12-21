# Vaultline Design System

**Direction:** Warm, calm, welcoming, and effortless for everyday people (parents and grandparents) — no technical jargon, no sharp edges, no cold terminal aesthetic.

## Colour Tokens
- **Surfaces:** `#0C0B0A` (warm deep base), `#151311` (soft card surface), `#1E1B18` (elevated interactive surface)
- **Text:** `#F6F2EB` (warm off-white), `#B8B0A4` (warm muted), `#847D72` (soft secondary)
- **Accent:** `#E8AD48` (warm amber) and `#F4C46B` (soft gold) for primary pill buttons and highlights
- **Semantic:** `#E06C62` (warm coral-red — gentle warning), `#82B386` (soft sage — safe/done)

## Typography
- **Headings:** `Fraunces` (warm, expressive serif, weights 400–600)
- **Body & Buttons:** `Nunito` (rounded, friendly sans-serif, minimum `17px` body, high contrast)

## Shapes, Touch Targets & Spacing
- **Buttons:** Fully rounded pill shapes (`999px`), minimum `56px` height, generous padding, thumb-friendly placement.
- **Cards:** Soft `26px` rounded corners with gentle shadows (`0 12px 32px rgba(0, 0, 0, 0.45)`).
- **Icons:** Friendly, slightly thicker (`2px` stroke) rounded icons.
- **Plain Language:** Never show technical words (Host, vault, hash, pairing, queue, sync log, encrypted) on main screens.

## Motion
- Smooth, relaxing 60fps spring animations powered by Motion One (`motion`) and CSS transforms.
- Soft press-in squish (`scale: 0.96`) with light haptic feedback on Android.
- Subtle CSS-only floating ambient glows (paused in background, max 4 shapes).
- Full `prefers-reduced-motion` support switching to simple fades.

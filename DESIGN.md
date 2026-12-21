# Vaultline Design System

**Direction:** One cohesive, warm, native-feeling photo app with zero jarring reloads.

## Unified Colour Palette
- **Backgrounds:** `#0E0D0C` (deep warm dark base), `#181614` (card surface), `#221F1C` (elevated interactive surface & bottom bar)
- **Text:** `#F5EFE6` (soft cream primary), `#B5ADA0` (warm muted), `#7D7569` (faint secondary)
- **One Warm Accent:** `#E5A94C` (warm amber-gold — primary buttons, active tabs, progress rings)
- **Semantic:** `#7AA36E` (safe / online), `#D45D56` (warning / error)

## Two-Font System (Bundled Offline WOFF2)
- **Headings:** `Fraunces` (weights 500, 700) — bundled locally via `@fontsource/fraunces` (`font-display: swap`).
- **Body & UI:** `Plus Jakarta Sans` (weights 400, 600, 700) — bundled locally via `@fontsource/plus-jakarta-sans` (`font-display: swap`).

## Shapes, Spacing & Native Feel
- **Cards:** `20px` radius (`--radius-card`), `0 8px 24px rgba(0,0,0,0.42)` soft shadow.
- **Buttons & Tags:** Pill (`999px`), minimum `48px` tap target (`52px` buttons), `user-select: none`, no tap highlight flash.
- **Motion:** 60fps `transform` & `opacity` only via Motion One (`motion`): 250ms tab cross-fade + 12px slide, shared-element photo open/close, 0.96 button press squish, first-visit card stagger, upload cloud pulse + drawn checkmark, skeleton shimmer, and `prefers-reduced-motion` simple fades.

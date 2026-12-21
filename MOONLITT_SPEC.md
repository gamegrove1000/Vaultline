# Vaultline — Moonlitt Design Specification

Adapted from **Moonlitt** by Flipping Hues S.r.l.s. for Vaultline's personal end-to-end encrypted cloud & laptop vault.

## 1. Visual Atmosphere & Colour System
- **Continuous Midnight Canvas (Dark Mode):** Edge-to-edge radial + vertical atmospheric gradient from deep midnight blue (`#050816`) through rich indigo (`#0D1535`) to subtle twilight violet (`#181640`), with a soft radial lunar aura (`rgba(147, 179, 255, 0.14)`) behind the central sphere.
- **Dawn / Light Mode (`[data-theme='light']`):** Soft morning sky alabaster (`#F4F7FC` → `#EAEFFA`), deep indigo ink (`#0F172A`), translucent frost pills.
- **No Boxed SaaS Clutter:** Primary metrics, sphere readout, and headers float directly on the continuous atmospheric canvas; only secondary grouped panels use whisper-thin translucent glass (`rgba(255, 255, 255, 0.055)` + `1px solid rgba(255, 255, 255, 0.1)`).

## 2. Typography & Visual Hierarchy
- **Primary Typeface:** `Plus Jakarta Sans` (bundled offline via `@fontsource/plus-jakarta-sans`).
- **Hierarchy:** Airy display greeting & storage readout (`clamp(1.7rem, 5vw, 2.3rem)`, weight 600–700, tight tracking `-0.025em`), small uppercase/wide-tracked micro-labels (`0.72rem`, `rgba(226, 232, 240, 0.62)`), tabular numbers for storage & calendar dates.

## 3. Main Home Screen (Personal Digital Universe)
- **Top Floating Controls:** Compact translucent circular/pill buttons for **Device selector**, **Search**, **Upload**, and **Settings**.
- **Central Luminous Storage Sphere:** Restrained 3D-lit SVG lunar orb with:
  - Subtle concentric orbital rings for connected devices (Phone, Personal Laptop, Family Laptop).
  - Tiny luminous starlight markers representing encrypted photos & videos.
  - Integrated circular storage-capacity arc around the orb.
- **Open Atmospheric Metrics:** Total/Used/Available storage, Connected device status, and Sync state displayed cleanly beneath the orb, followed by the 3-option Storage Destination selector (`Personal laptop`, `Family laptop`, `Phone-only encrypted vault`) and recent photos strip.

## 4. Lunar-Calendar Storage Timeline & Media Library
- **Storage Calendar:** Monthly 7-column grid inspired by Moonlitt's lunar calendar, rendering real upload/backup activity markers per day from `queueStorage` (`createdAt`), with month label and day-tap summary.
- **Media Library (`Photos`):** Edge-to-edge virtualized thumbnail grid, date headers, search, `All / Favourites / Albums` pills, multi-select, and full-screen photo viewer.

## 5. Motion & Android Performance
- Native WebView scrolling (`overflow-x: clip` only on `.spa-shell`, `overscroll-behavior-y: contain`, `-webkit-overflow-scrolling: touch`).
- Zero heavy `backdrop-filter` blur layers that cause Android WebView tile-memory spikes; crisp RGBA translucent materials instead.
- Respects `prefers-reduced-motion: reduce`.

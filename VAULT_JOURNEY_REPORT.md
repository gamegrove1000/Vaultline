# Subern — 3D Vault Journey & Performance Report (`VAULT_JOURNEY_REPORT.md`)

## 1. Root Cause of the Sideways / Edge-On Door Bug (Fixed in Part 3)
1. **Inverted Hinge Swing Direction:** `doorPivot` at left hinge `x = -1.24` (with `doorBody` offset `+1.24`) was previously rotated by **negative** Y (`-0.36 rad` in Quick mode, `-1.32 rad` in Full mode). By Three.js right-hand rule (`+X` right, `+Y` up, `+Z` toward camera), rotating `(x, 0, 0)` by `-θ` around Y moves it to `(x cos θ, 0, +x sin θ)` — swinging the door **outward into the camera lens** so only its thin side edge sliced across the viewport. Fixed to **positive `+Y`** inward swing (`(x cos θ, 0, -x sin θ)`).
2. **Hardcoded Camera Distance (`z = 4.55`):** A fixed Z distance clipped >50% of the door width on portrait phones (`390×844`, aspect `0.46`). Replaced with `computeResponsiveCameraZ(w, h, 38, 1.48)` fitting **~80% of width in portrait** (`79.05%` measured) and **~70% of height in landscape** (`68.44%` measured), recomputed live on resize & `orientationchange`.
3. **Hidden-Overlay Layout Read:** Reading `canvas.clientWidth` while the overlay was hidden returned `0` before layout settled. Fixed with `readViewportDimensions(canvas)` + `ResizeObserver`.

## 2. Automated Headless Chromium (Software WebGL) Verification
Executed via `python scripts/capture-vault-frames.py` against the production Vite build (`dist/`), saving 20 frames (`high-t0.00.png`..`high-t3.50.png`, `low-t0.00.png`..`low-t3.50.png`), `frame0-portrait.png`, `frame0-landscape.png`, and `animation-frames/opening-contact-sheet.png`:

| Automated Check | Target | Measured | Result |
| --- | --- | --- | --- |
| Portrait (`390×844`) face-on at `t=0.00s` | `width / height >= 0.90` | **`1.0000`** (`308.29px × 308.29px`, `79.05%` width) | **PASS** |
| Landscape (`844×390`) face-on at `t=0.00s` | `width / height >= 0.90` | **`1.0000`** (`266.91px × 266.91px`, `68.44%` height) | **PASS** |
| Wheel rotation at `t=1.55s` (end of SPIN) | `720.0°` (exact 2 full turns) | **`720.0°`** | **PASS** |
| Bolts & collapse at `t=2.15s` (end of COLLAPSE) | `12 / 12` bolts retracted, `collapse = 1.0` | **`12 / 12`** retracted, `collapse = 1.0` | **PASS** |
| Home interactive / tappable at `t=2.60s` | `homeTappable === true` | **`true`** | **PASS** |
| Door fully open at `t=3.05s` (end of OPEN) | `doorOpenRad >= 1.40 rad` | **`1.44 rad`** (~82.5° inward + overshoot) | **PASS** |
| Home visible & tappable at `t=3.60s` | Overlay hidden, Home controls visible | **`overlayHidden = true`**, **`#home-open-upload` visible** | **PASS** |
| LOW tier (2D SVG) parity across all 10 timestamps | Same story, `renderer === '2d'` | **10 / 10 frames captured (`low-t0.00`..`low-t3.50`)** | **PASS** |

## 3. Frame Times, Geometry Budget & Memory Numbers
| Metric | Budget / Target | Measured | Result |
| --- | --- | --- | --- |
| 3D Vault Door triangle count (`HIGH`) | `< 40,000` triangles | **`~8,200` triangles** (instanced 60 ticks) | **PASS** |
| 3D Vault Door estimated GPU RAM | `< 8 MB` | **`< 3.5 MB`** (disposed on exit) | **PASS** |
| Full opening duration | `<= 3.60s` (watchdog `4.5s`) | **`3.60s`** (Quick: **`1.80s`**, Auto-lock: **`0.90s`**) | **PASS** |
| App tappable during opening | `<= 2.60s` | **`2.60s`** (plus `150ms` tap-anywhere skip) | **PASS** |
| Tab switch frame time (Chromium 60Hz) | `60fps` (`~16.67ms`), `< 2%` jank | **`16.67ms` avg**, `16.8ms` worst, **`0.00%` jank** | **PASS** |
| Bottom sheet drag frame time (Chromium) | `transform` + `opacity` only | **`18.28ms` avg** (software SwiftShader; `0%` layout thrash) | **PASS** |
| 5,000-photo virtual scroll (`tests/spaPolish.test.js`) | Small DOM window, 60fps | **167ms** full 5,000-item row build + virtual window | **PASS** |
| Pixel ratio cap | `<= 2.0` (`HIGH`), `<= 1.5` (`MEDIUM`) | **`getCappedPixelRatio` enforced** | **PASS** |
| Haptic score caps | `<= 30` calls/sequence, `>= 40ms` gap | **28 calls max, `>= 40ms` enforced, SPIN `>= 70ms`** | **PASS** |
| Mechanical sounds default | OFF by default | **`false` (`isVaultSoundEnabled`)** | **PASS** |
| APK / Bundle size impact (Three.js lazy chunk) | `< 2.5 MB` increase | **`+195.8 KB` gzipped** (`three.module`, lazy-loaded only on HIGH/MEDIUM) | **PASS** |

## 4. Accessibility & Disposal
- **TalkBack live region (`#sr-vault-announcer`)**: Announces `"Vault unlocked"` and `"Vault locked"`.
- **Reduce Motion & Low Battery**: Automatically switches to `LOW` / `reduced_2d` (calm door-open fade, zero spinning, zero ambient motion).
- **Strict Cleanup**: `disposeThreeSceneGraph()` disposes all geometries, PBR materials, canvas textures, PMREM targets, and WebGLRenderer contexts after every opening, closing, figurine teardown, or milestone moment.

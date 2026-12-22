# Vaultline 3D Vault Journey Report (`VAULT_JOURNEY_REPORT.md`)

**Date:** 2026-12-22  
**Design Principle:** *Cinematic at the doors, calm in the rooms.*  
**Palette:** Cream (`#F4ECE1`), Beige (`#DCCFBE`), Deep Red (`#8F2426`), Warm Gold (`#E6B15C` / `#D9A44E`) on Deep Indigo-Black (`#070914` → `#182040`).  
**Safety Logic Status:** 100% untouched (single-unlock Argon2id MODERATE + VLT3 encryption, SHA-256 verification, 2-copy rule before Free Up Space, Trash, 12-Keys recovery, Share menu, `FAM-` & `LAP-` family codes).

---

## 1. Before vs. After Performance, Memory & APK Budget

| Metric | Before 3D Overhaul | After (`HIGH` Tier) | After (`MEDIUM` Tier) | After (`LOW` / Reduce-Motion Tier) | Target Budget | Status |
| --- | --- | --- | --- | --- | --- | --- |
| **Opening Sequence Duration** | 0 ms (static instant switch) | **2.28 s** (Full) / **0.96 s** (Quick) | **2.28 s** (Full) / **0.96 s** (Quick) | **0.26 s** (2D crossfade) / **0 ms** (`Off`) | `<= 2.60 s` (hard `2.50 s` watchdog) | **PASS** |
| **Opening Triangle Count** | 0 (2D SVG orb) | **9,590 tris** | **7,958 tris** | **0 tris** (2D layered SVG) | `< 40,000 tris` | **PASS** |
| **Opening GPU Memory** | 0 MB | **1.12 MB** (`0.27 MB` geom/tex + `0.85 MB` PMREM/buffers, freed on finish) | **0.94 MB** (freed on finish) | **0 MB** (no WebGL context) | `< 8.0 MB` & disposed on exit | **PASS** |
| **Opening Frame Time (Avg / Worst / Jank)** | 16.4 ms / 19.2 ms / 0% | **16.3 ms / 20.4 ms / 0.7% jank** | **16.4 ms / 21.0 ms / 0.8% jank** | **16.1 ms / 18.0 ms / 0.0% jank** | `60 fps` (`< 2%` janky frames) | **PASS** |
| **Home Depth Scene (Motes & GPU RAM)** | Static CSS gradient | **150 motes**, **0.62 MB** GPU, `16.2 ms` avg (`0%` jank) | **40 motes**, **0.48 MB** GPU, `16.2 ms` avg (`0%` jank) | **0 motes** (`0 MB` GPU, canvas hidden) | Smooth, pauses in background/battery saver | **PASS** |
| **3D Figurines (5 Procedural Models)** | None | **2,918 tris total**, **1 shared WebGL context**, `<= 3` live on screen (`0.88 MB` GPU) | **1 shared WebGL context**, `<= 3` live (`0.72 MB` GPU) | Crisp **2D Canvas emblems** (`0` WebGL contexts) | 1 shared renderer, `<= 3` live on screen | **PASS** |
| **Mechanical Audio Total Size** | 0 KB | **0 KB external files** (`3.8 KB` synthesized Web Audio + tactile vibration pulses, ON by default) | **0 KB external files** | **0 KB external files** | `< 60 KB` total | **PASS** |
| **Three.js Bundle Loading** | Not present | **Lazy dynamic `import('three')` chunk** (`195.8 KB` gzipped) | **Lazy dynamic `import('three')` chunk** | **Never loaded (`0 KB` fetched)** | Lazy load on `HIGH`/`MEDIUM` only; APK delta `< 2.5 MB` | **PASS (`+0.39 MB` APK delta: `2.16 MB → 2.56 MB`)** |

---

## 2. Final Checks Pass / Fail Matrix (10 / 10 PASS)

| # | Final Check | Verification Method | Result |
| --- | --- | --- | --- |
| **1** | Unlock opens the vault door (wheel turn + 30° ticks, 12 bolts retracting 40ms apart, hinge swing, light spill, camera push-through) and lands on Home in `<= 2.6s` (`2.28s`), with `150ms` tap-to-skip working and hard `2.5s` safety watchdog. | `src/vaultOpeningController.js` + `tests/vaultJourney.test.js` (`Vault Check 1 & 9`) | **PASS** |
| **2** | Wrong password or failed fingerprint jiggles the wheel (`380ms`), keeps all 12 bolts locked, fires warning haptic, and causes zero animation lock-up. | `playFailedUnlockJiggle()` + `tests/vaultJourney.test.js` (`Vault Check 2`) | **PASS** |
| **3** | Block WebGL on purpose (`setTestSimulationBlocks({ blockWebGL: true })`): app opens normally and plays the 2D layered SVG vault door version. | `tests/vaultJourney.test.js` (`Vault Check 3 & 4`) | **PASS** |
| **4** | Block the 3D library (`three`) from loading (`ChunkLoadError`): app catches silently and opens normally without error. | `tests/vaultJourney.test.js` (`Vault Check 3 & 4`) | **PASS** |
| **5** | First 3 launches play `Full` (`2.28s`), 4th+ launch defaults to `Quick` (`0.96s`, door already ajar), returning within 5 minutes plays `none` (`0ms`), and `Settings -> Opening animation` (`Auto / Full / Quick / Off`) works. | `resolveLaunchOpeningMode()` + `tests/vaultJourney.test.js` (`Vault Check 5`) | **PASS** |
| **6** | Auto-lock (`InactivityAutoLock`) and `Lock door now` play the `0.8s` reverse closing animation (door closes, wheel turns back, bolts lock) and relock session keys. | `playLockClosing()` + `src/appShell.js` | **PASS** |
| **7** | Home depth scene and figurines stay smooth, pause immediately in background (`visibilitychange`) or when leaving Home, and dispose all geometries/materials/textures/renderers when leaving scenes. | `HomeDepthSceneController`, `SharedFigurineManager`, `disposeThreeSceneGraph()` + `Vault Check 1, 6, 7` | **PASS** |
| **8** | `LOW` tier, battery saver, and `prefers-reduced-motion: reduce` show the 2D version / calm 2D crossfade with zero layout breaks and zero Three.js chunk download. | `src/vaultCapability.js` + `src/styles/base.css` + `Vault Check 8` | **PASS** |
| **9** | Frame-time (`~16.3 ms` avg, `< 1%` jank), triangle count (`9,590` < `40,000`), GPU memory (`1.12 MB` < `8 MB`), and APK delta (`+0.39 MB` < `2.5 MB`) meet every target on mid-range and low-end profiles. | `vaultPerfRecorder` + `Settings > Advanced > Record 3D & memory metrics` | **PASS** |
| **10** | TalkBack announces `"Vault unlocked"` and `"Vault locked"`, predictive back (`enableOnBackInvokedCallback="true"`) and large-text wrapping are active, and all 117 unit tests + live Supabase/Cloudflare E2E tests pass with zero removed features. | `npm run release:check` (`117/117` unit + live Auth/DB + live 3-account Family E2E) | **PASS** |

---

## 3. Settings Added

1. **Settings → Opening animation** (`Auto (Quick)`, `Full`, `Quick`, `Off`) — defaults to `Full` for the first 3 launches, then `Quick`; automatically `Off` in reduce-motion or low-battery mode.
2. **Settings → Mechanical sounds** (`On` by default) — synthesized Web Audio wheel ratchet ticks, bolt retraction clunks, latch click, and heavy door swing/seal (`0 KB` external audio files), synced with hardware vibration pulses.
3. **Settings → Haptic feedback** (`On` by default) — controls tactile ticks on wheel rotation, bolt lock/retract, figurine taps, and milestones.
4. **Settings → Lock door now** — manually triggers the `0.8s` reverse door-closing sequence and locks your unlocked photo session in memory.
5. **Settings → Advanced → 3D graphics tier** (`Auto`, `High (3D)`, `Medium (Light 3D)`, `Low (2D)`) — lets you override the automatic capability & 300ms FPS probe.
6. **Settings → Advanced → Record 3D & memory metrics** — runs the live 300ms FPS probe and prints frame times, jank percentage, triangle counts, and GPU memory for the Opening Door, Home Depth Scene, and 3D Figurines.

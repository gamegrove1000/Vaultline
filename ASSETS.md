# Vaultline 3D, Audio, Font & Brand Assets Inventory (`ASSETS.md`)

Every visual, 3D, audio, and font asset in Vaultline is either **100% built procedurally in code** (zero third-party 3D model files) or uses **permissive open-source / project-owned licenses**.

| Asset / Component | Source File | Type | Size | License |
| --- | --- | --- | --- | --- |
| **3D Vault Door Scene** (outer frame, hinge barrels, bevelled cream/crimson disc, 12 rim bolts, 60 instanced dial ticks, 6-spoke wheel with brass ball ends & keyhole hub, procedural PMREM studio reflections, additive glow planes) | `src/vaultDoorScene.js` | Procedural Three.js geometry & canvas gradient texture (built in code) | `0 KB` external (`~7,100` tris) | **Project-authored (Original / CC0-equivalent)** |
| **Home Calm Depth Scene** (floating warm dust motes & soft light shafts) | `src/homeDepthScene.js` | Procedural Three.js `Points` + radial canvas sprite (built in code) | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **3D Figurine: Vault Key** | `src/figurines.js` (`buildFigurineMesh('key')`) | Procedural Three.js low-poly primitives | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **3D Figurine: Safe Deposit Box** | `src/figurines.js` (`buildFigurineMesh('depositBox')`) | Procedural Three.js low-poly primitives | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **3D Figurine: Miniature Laptop** | `src/figurines.js` (`buildFigurineMesh('laptop')`) | Procedural Three.js low-poly primitives | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **3D Figurine: Security Lock Shield** | `src/figurines.js` (`buildFigurineMesh('shield')`) | Procedural Three.js low-poly primitives | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **3D Figurine: Family Group Figures** | `src/figurines.js` (`buildFigurineMesh('familyFigures')`) | Procedural Three.js low-poly primitives | `0 KB` external | **Project-authored (Original / CC0-equivalent)** |
| **2D Layered Vault Door Fallback** | `index.html` (`#vault-opening-2d`) & `public/logo.svg` | Inline SVG & project brand mark | `< 2 KB` | **Project-authored (Original)** |
| **Mechanical Vault Sounds** (`wheelTick`, `boltClunk`, `latchClick`, `doorWhoosh`) | `src/vaultAudio.js` | Real-time Web Audio API oscillator & filtered-noise synthesis (zero external audio files) | `0 KB` external (`< 3 KB` JS, well under `60 KB` limit) | **Project-authored (Original / CC0)** |
| **Three.js 3D Engine** (`three`) | `node_modules/three` (lazy dynamic chunk) | WebGL 3D math & PBR renderer | `~168 KB` gzipped | **MIT License** |
| **Fraunces Display Typeface** | `@fontsource/fraunces` | Bundled offline WOFF2 | Local bundle | **SIL Open Font License 1.1 (OFL-1.1)** |
| **Plus Jakarta Sans UI Typeface** | `@fontsource/plus-jakarta-sans` | Bundled offline WOFF2 | Local bundle | **SIL Open Font License 1.1 (OFL-1.1)** |

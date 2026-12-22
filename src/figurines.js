/**
 * PART 6: Procedural Low-Poly 3D Figurines with ONE Shared Offscreen Renderer.
 * Figurines (all built 100% in code — zero external models):
 * 1. 'key'           — Warm brass vault key (Account / My Keys header)
 * 2. 'depositBox'    — Crimson & brass safe deposit box (Albums & Family Album)
 * 3. 'laptop'        — Miniature cream & indigo open laptop (My Laptop card)
 * 4. 'shield'        — Bevelled brass & deep-red lock shield (Security status)
 * 5. 'familyFigures' — Group of three simple cream/gold figures (Family Group)
 *
 * Rules enforced:
 * - ONE shared WebGLRenderer for ALL figurines (never multiple WebGL contexts).
 * - Copies frames into 2D <canvas data-figurine="..."> slots; re-renders ONLY while visible/animating.
 * - Strictly caps live active figurines on screen to <= 3.
 * - Tap reaction: playful 360-degree spin + soft haptic.
 * - Graceful crisp 2D canvas drawing on LOW tier / reduced motion / WebGL blocked.
 */
import {
  getEffectiveVaultTier,
  loadThreeLazy,
  getCappedPixelRatio,
  isReducedMotionPreferred,
  isBatterySaverActive,
} from './vaultCapability.js';
import { playLatchClickSound } from './vaultAudio.js';
import { disposeThreeSceneGraph, estimateSceneGpuMemoryMb, vaultPerfRecorder } from './vaultPerfRecorder.js';

export const MAX_LIVE_FIGURINES = 3;
export const FIGURINE_TYPES = ['key', 'depositBox', 'laptop', 'shield', 'familyFigures'];

export function buildFigurineMesh(THREE, kind) {
  const group = new THREE.Group();
  const brass = new THREE.MeshStandardMaterial({ color: 0xd9a44e, metalness: 0.82, roughness: 0.24 });
  const cream = new THREE.MeshStandardMaterial({ color: 0xf4ece1, metalness: 0.35, roughness: 0.42 });
  const red = new THREE.MeshStandardMaterial({ color: 0x8f2426, metalness: 0.38, roughness: 0.35 });
  const indigo = new THREE.MeshStandardMaterial({ color: 0x182040, metalness: 0.45, roughness: 0.4 });

  if (kind === 'key') {
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.085, 12, 24), brass);
    bow.position.y = 0.42;
    const gem = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 12), red);
    gem.position.y = 0.42;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.92, 12), brass);
    shaft.position.y = -0.18;
    const tooth1 = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.07), brass);
    tooth1.position.set(0.13, -0.44, 0);
    const tooth2 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 0.07), brass);
    tooth2.position.set(0.1, -0.58, 0);
    group.add(bow, gem, shaft, tooth1, tooth2);
    group.rotation.z = -0.35;
  } else if (kind === 'depositBox') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.62, 0.78), red);
    body.position.y = -0.06;
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.12, 0.82), cream);
    lid.position.y = 0.31;
    const latch = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, 0.08), brass);
    latch.position.set(0, 0.18, 0.41);
    group.add(body, lid, latch);
    group.userData.lid = lid;
  } else if (kind === 'laptop') {
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.07, 0.78), cream);
    base.position.y = -0.32;
    const screenFrame = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.74, 0.06), cream);
    screenFrame.position.set(0, 0.06, -0.34);
    screenFrame.rotation.x = -0.16;
    const display = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 0.58), indigo);
    display.position.set(0, 0.06, -0.305);
    display.rotation.x = -0.16;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 12), brass);
    dot.position.set(0, 0.06, -0.28);
    group.add(base, screenFrame, display, dot);
  } else if (kind === 'shield') {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.22, 0.96, 6), red);
    body.scale.z = 0.35;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.055, 10, 20), brass);
    rim.position.set(0, 0.08, 0.2);
    const shackle = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.04, 10, 16, Math.PI), brass);
    shackle.position.set(0, 0.2, 0.2);
    group.add(body, rim, shackle);
  } else {
    // 'familyFigures': 3 simple warm low-poly figures
    const specs = [
      { x: -0.4, scale: 0.86, mat: cream },
      { x: 0, scale: 1.04, mat: brass },
      { x: 0.4, scale: 0.9, mat: red },
    ];
    for (const s of specs) {
      const fig = new THREE.Group();
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.2, 0.52, 12), s.mat);
      torso.position.y = -0.16;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 12), cream);
      head.position.y = 0.24;
      fig.add(torso, head);
      fig.position.x = s.x;
      fig.scale.setScalar(s.scale);
      group.add(fig);
    }
  }

  return group;
}

function draw2DFallbackFigurine(canvas, kind) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = (canvas.width = 96);
  const h = (canvas.height = 96);
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  ctx.translate(48, 48);
  ctx.fillStyle = 'rgba(230, 177, 92, 0.14)';
  ctx.beginPath();
  ctx.arc(0, 0, 36, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#E6B15C';
  ctx.fillStyle = '#8F2426';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'key') {
    ctx.beginPath();
    ctx.arc(0, -10, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 22);
    ctx.moveTo(0, 14);
    ctx.lineTo(8, 14);
    ctx.moveTo(0, 20);
    ctx.lineTo(6, 20);
    ctx.stroke();
  } else if (kind === 'laptop') {
    ctx.strokeRect(-18, -14, 36, 22);
    ctx.beginPath();
    ctx.moveTo(-24, 12);
    ctx.lineTo(24, 12);
    ctx.stroke();
  } else if (kind === 'depositBox') {
    ctx.fillRect(-18, -10, 36, 24);
    ctx.strokeRect(-18, -10, 36, 24);
  } else if (kind === 'familyFigures') {
    for (const dx of [-14, 0, 14]) {
      ctx.beginPath();
      ctx.arc(dx, -8, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(dx, 12, 8, Math.PI, 0);
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

export class SharedFigurineManager {
  constructor() {
    this.renderer = null;
    this.offscreenCanvas = null;
    this.camera = null;
    this.entries = new Map(); // canvasEl -> { kind, scene, mesh, visible, spinBoost, angle }
    this.observer = null;
    this.rafId = 0;
  }

  async init() {
    if (typeof document === 'undefined') return { mode: '2d', count: 0 };
    const slots = [...document.querySelectorAll('canvas[data-figurine]')];
    if (!slots.length) return { mode: '2d', count: 0 };

    const tier = getEffectiveVaultTier();
    const THREE = await loadThreeLazy({ tier });

    if (!THREE || tier === 'low' || isReducedMotionPreferred()) {
      for (const el of slots) draw2DFallbackFigurine(el, el.dataset.figurine);
      return { mode: '2d', count: slots.length };
    }

    try {
      this.offscreenCanvas = document.createElement('canvas');
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.offscreenCanvas,
        alpha: true,
        antialias: tier === 'high',
        powerPreference: 'low-power',
      });
      this.renderer.setPixelRatio(getCappedPixelRatio(tier));
      this.renderer.setSize(128, 128, false);

      this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 10);
      this.camera.position.set(0, 0.2, 2.65);
      this.camera.lookAt(0, 0, 0);

      let totalGpuMb = 0;
      for (const el of slots) {
        const kind = el.dataset.figurine || 'shield';
        el.width = 128;
        el.height = 128;
        const scene = new THREE.Scene();
        const keyL = new THREE.DirectionalLight(0xffe5bd, 2.3);
        keyL.position.set(2, 3, 3);
        const rimL = new THREE.DirectionalLight(0x82a4ff, 1.3);
        rimL.position.set(-2, -1, 2);
        scene.add(keyL, rimL, new THREE.AmbientLight(0x303654, 1.2));

        const mesh = buildFigurineMesh(THREE, kind);
        scene.add(mesh);
        totalGpuMb += estimateSceneGpuMemoryMb(scene, 0);

        const entry = { el, kind, scene, mesh, visible: false, spinBoost: 0, angle: Math.random() * 2 };
        this.entries.set(el, entry);

        // Render initial still frame immediately
        this.renderEntryOnce(entry);

        // Tap reaction: playful spin + soft haptic
        el.addEventListener('click', () => {
          entry.spinBoost = 0.26;
          playLatchClickSound();
          this.ensureLoop();
        });
      }

      vaultPerfRecorder.metrics.figurines.gpuMemMb = Number((totalGpuMb + 0.18).toFixed(2));
      vaultPerfRecorder.metrics.figurines.sharedContexts = 1;

      if (typeof IntersectionObserver !== 'undefined') {
        this.observer = new IntersectionObserver(
          (changes) => {
            for (const c of changes) {
              const ent = this.entries.get(c.target);
              if (ent) ent.visible = c.isIntersecting;
            }
            this.ensureLoop();
          },
          { threshold: 0.1 }
        );
        for (const el of slots) this.observer.observe(el);
      }

      document.addEventListener('visibilitychange', () => this.ensureLoop());
      return { mode: '3d', count: slots.length, sharedContexts: 1 };
    } catch {
      this.dispose();
      for (const el of slots) draw2DFallbackFigurine(el, el.dataset.figurine);
      return { mode: '2d', count: slots.length };
    }
  }

  renderEntryOnce(entry) {
    if (!this.renderer || !this.offscreenCanvas) return;
    this.renderer.clear();
    this.renderer.render(entry.scene, this.camera);
    const ctx = entry.el.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, entry.el.width, entry.el.height);
      ctx.drawImage(this.offscreenCanvas, 0, 0, entry.el.width, entry.el.height);
    }
  }

  getActiveLiveEntries() {
    if (typeof document !== 'undefined' && document.hidden) return [];
    if (isReducedMotionPreferred() || isBatterySaverActive() || getEffectiveVaultTier() === 'low') return [];
    const vis = [];
    for (const ent of this.entries.values()) {
      if (ent.visible || ent.spinBoost > 0.005) {
        vis.push(ent);
        if (vis.length >= MAX_LIVE_FIGURINES) break; // Hard cap at 3 live figurines on screen!
      }
    }
    return vis;
  }

  ensureLoop() {
    const active = this.getActiveLiveEntries();
    vaultPerfRecorder.metrics.figurines.activeCount = active.length;
    if (!active.length) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      return;
    }
    if (this.rafId) return;

    let last = performance.now();
    const loop = (now) => {
      const live = this.getActiveLiveEntries();
      vaultPerfRecorder.metrics.figurines.activeCount = live.length;
      if (!live.length || !this.renderer) {
        this.rafId = 0;
        return;
      }
      const dt = now - last;
      last = now;

      for (const ent of live) {
        ent.angle += 0.012 + ent.spinBoost;
        ent.spinBoost *= 0.91;
        ent.mesh.rotation.y = ent.angle;
        ent.mesh.position.y = Math.sin(now * 0.002 + ent.angle) * 0.05;
        this.renderEntryOnce(ent);
      }

      if (dt > 0 && vaultPerfRecorder.metrics.figurines.frames < 60) {
        vaultPerfRecorder.recordFrameBatch('figurines', [dt], { activeCount: live.length });
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  dispose() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.observer?.disconnect?.();
    for (const ent of this.entries.values()) {
      disposeThreeSceneGraph({ scene: ent.scene });
    }
    this.entries.clear();
    disposeThreeSceneGraph({ renderer: this.renderer });
    this.renderer = null;
  }
}

/**
 * PART 5: Inside the Vault — Calm Real-Time Home Depth Scene.
 * - One lightweight WebGL canvas behind normal HTML DOM (all text & buttons remain normal HTML).
 * - Floating dust motes: 150 on HIGH, 40 on MEDIUM, 0 on LOW.
 * - Soft additive light shafts + gentle parallax from phone tilt or touch (clamped to <= 12px).
 * - Automatically pauses rendering when hidden, backgrounded, leaving Home, battery saver, reduced motion, or LOW tier.
 */
import {
  getEffectiveVaultTier,
  loadThreeLazy,
  getCappedPixelRatio,
  isReducedMotionPreferred,
  isBatterySaverActive,
} from './vaultCapability.js';
import { disposeThreeSceneGraph, estimateSceneGpuMemoryMb, vaultPerfRecorder } from './vaultPerfRecorder.js';

export function getMoteCountForTier(tier) {
  if (tier === 'high') return 150;
  if (tier === 'medium') return 40;
  return 0;
}

export function clampParallaxPx(dx, dy, maxPx = 12) {
  const cx = Math.max(-maxPx, Math.min(maxPx, Number(dx) || 0));
  const cy = Math.max(-maxPx, Math.min(maxPx, Number(dy) || 0));
  return { x: Number(cx.toFixed(2)), y: Number(cy.toFixed(2)) };
}

function makeMoteSprite(THREE) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
  g.addColorStop(0, 'rgba(255, 244, 218, 0.95)');
  g.addColorStop(0.5, 'rgba(230, 177, 92, 0.45)');
  g.addColorStop(1, 'rgba(230, 177, 92, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

export class HomeDepthSceneController {
  constructor() {
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.points = null;
    this.shafts = [];
    this.rafId = 0;
    this.isHomeActive = true;
    this.paused = false;
    this.targetParallax = { x: 0, y: 0 };
    this.currentParallax = { x: 0, y: 0 };
    this.cleanups = [];
  }

  shouldPause() {
    const tier = getEffectiveVaultTier();
    const docHidden = typeof document !== 'undefined' ? document.hidden : false;
    return !this.isHomeActive || docHidden || tier === 'low' || isReducedMotionPreferred() || isBatterySaverActive();
  }

  async init(canvasEl = typeof document !== 'undefined' ? document.getElementById('home-depth-canvas') : null) {
    this.canvas = canvasEl;
    if (!this.canvas) return { active: false, reason: 'no_canvas' };

    const tier = getEffectiveVaultTier();
    const moteCount = getMoteCountForTier(tier);
    vaultPerfRecorder.metrics.homeDepth.motes = moteCount;

    if (moteCount === 0) {
      this.canvas.classList.add('hidden');
      this.paused = true;
      return { active: false, tier: 'low', motes: 0 };
    }

    const THREE = await loadThreeLazy({ tier });
    if (!THREE) {
      this.canvas.classList.add('hidden');
      this.paused = true;
      return { active: false, tier: 'low', motes: 0 };
    }

    try {
      this.canvas.classList.remove('hidden');
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        alpha: true,
        antialias: false,
        powerPreference: 'low-power',
      });
      this.renderer.setPixelRatio(getCappedPixelRatio(tier));
      const w = window.innerWidth || 390;
      const h = window.innerHeight || 800;
      this.renderer.setSize(w, h, false);

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(45, w / Math.max(1, h), 0.1, 20);
      this.camera.position.z = 5;

      // Floating dust motes (150 HIGH, 40 MEDIUM)
      const positions = new Float32Array(moteCount * 3);
      const phases = new Float32Array(moteCount);
      for (let i = 0; i < moteCount; i += 1) {
        positions[i * 3] = (Math.random() - 0.5) * 6.4;
        positions[i * 3 + 1] = (Math.random() - 0.5) * 8.0;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
        phases[i] = Math.random() * Math.PI * 2;
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.motePhases = phases;

      const mat = new THREE.PointsMaterial({
        size: tier === 'high' ? 0.085 : 0.095,
        map: makeMoteSprite(THREE),
        transparent: true,
        opacity: 0.62,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.points = new THREE.Points(geom, mat);
      this.scene.add(this.points);

      // Soft Warm Light Shafts (2 subtle additive diagonal planes)
      for (let s = 0; s < 2; s += 1) {
        const shaftMat = new THREE.MeshBasicMaterial({
          color: s === 0 ? 0xf5d49b : 0x8f2426,
          transparent: true,
          opacity: s === 0 ? 0.045 : 0.03,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const shaft = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 9), shaftMat);
        shaft.position.set(s === 0 ? -1.1 : 1.25, 0.4, -1.5);
        shaft.rotation.z = -0.38;
        this.scene.add(shaft);
        this.shafts.push(shaft);
      }

      vaultPerfRecorder.metrics.homeDepth.gpuMemMb = estimateSceneGpuMemoryMb(this.scene, 32 * 32 * 4);
      this.bindSensorsAndVisibility();
      this.syncRunState();
      return { active: true, tier, motes: moteCount };
    } catch {
      this.dispose();
      this.canvas.classList.add('hidden');
      return { active: false, tier: 'low', motes: 0 };
    }
  }

  bindSensorsAndVisibility() {
    if (typeof window === 'undefined') return;

    const onVis = () => this.syncRunState();
    document.addEventListener('visibilitychange', onVis);

    const onPointer = (e) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 24;
      const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 24;
      this.targetParallax = clampParallaxPx(nx, ny, 12);
    };
    window.addEventListener('pointermove', onPointer, { passive: true });

    const onOrient = (e) => {
      if (typeof e.gamma === 'number' && typeof e.beta === 'number') {
        this.targetParallax = clampParallaxPx(e.gamma * 0.4, (e.beta - 45) * 0.3, 12);
      }
    };
    window.addEventListener('deviceorientation', onOrient, { passive: true });

    const onResize = () => {
      if (!this.renderer || !this.camera) return;
      const w = window.innerWidth || 390;
      const h = window.innerHeight || 800;
      this.camera.aspect = w / Math.max(1, h);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    };
    window.addEventListener('resize', onResize, { passive: true });

    this.cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('deviceorientation', onOrient);
      window.removeEventListener('resize', onResize);
    });
  }

  setRouteActive(isHome) {
    this.isHomeActive = Boolean(isHome);
    if (this.canvas) {
      this.canvas.classList.toggle('hidden', !this.isHomeActive || this.shouldPause());
    }
    this.syncRunState();
  }

  syncRunState() {
    if (this.shouldPause()) {
      this.paused = true;
      vaultPerfRecorder.metrics.homeDepth.pausedInBg = true;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      return;
    }
    if (!this.renderer || this.rafId) return;
    this.paused = false;
    this.canvas?.classList.remove('hidden');

    let last = performance.now();
    const sampleDeltas = [];

    const loop = (now) => {
      if (this.shouldPause() || !this.renderer) {
        this.rafId = 0;
        this.paused = true;
        return;
      }
      const dt = now - last;
      last = now;
      if (dt > 0 && sampleDeltas.length < 60) {
        sampleDeltas.push(dt);
        if (sampleDeltas.length === 60) {
          vaultPerfRecorder.recordFrameBatch('homeDepth', sampleDeltas);
        }
      }

      // Smooth 12px max parallax translation converted to shallow world units
      this.currentParallax.x += (this.targetParallax.x - this.currentParallax.x) * 0.08;
      this.currentParallax.y += (this.targetParallax.y - this.currentParallax.y) * 0.08;
      this.camera.position.x = (this.currentParallax.x / 12) * 0.18;
      this.camera.position.y = -(this.currentParallax.y / 12) * 0.18;

      if (this.points) {
        const pos = this.points.geometry.attributes.position;
        const arr = pos.array;
        const t = now * 0.00035;
        for (let i = 0; i < pos.count; i += 1) {
          arr[i * 3 + 1] += 0.0018;
          arr[i * 3] += Math.sin(t + this.motePhases[i]) * 0.0007;
          if (arr[i * 3 + 1] > 4.0) arr[i * 3 + 1] = -4.0;
        }
        pos.needsUpdate = true;
      }

      this.renderer.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  dispose() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    const res = disposeThreeSceneGraph({ scene: this.scene, renderer: this.renderer });
    this.renderer = null;
    this.scene = null;
    this.points = null;
    return res;
  }
}

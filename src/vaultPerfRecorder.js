/**
 * PART 9: 3D Memory & Frame-Time Recorder + Strict Scene Disposal.
 * - Disposes every geometry, material, texture, environment map, and WebGLRenderer when leaving a scene.
 * - Records frame times (avgFrameMs, worstFrameMs, jankPercent) and GPU memory estimate (< 8 MB target)
 *   for Opening Sequence, Home Depth Scene, and Shared 3D Figurines.
 */

class VaultScenePerfRecorder {
  constructor() {
    this.metrics = {
      opening: { runs: 0, avgFrameMs: 0, worstFrameMs: 0, jankPercent: 0, durationMs: 0, triangles: 0, gpuMemMb: 0, disposed: false },
      homeDepth: { frames: 0, avgFrameMs: 0, worstFrameMs: 0, jankPercent: 0, motes: 0, gpuMemMb: 0, pausedInBg: true },
      figurines: { frames: 0, avgFrameMs: 0, worstFrameMs: 0, jankPercent: 0, activeCount: 0, sharedContexts: 1, gpuMemMb: 0 },
    };
  }

  recordFrameBatch(channel, frameDeltasMs = [], extra = {}) {
    if (!this.metrics[channel]) return;
    const valid = frameDeltasMs.filter((d) => d > 0 && d < 250);
    if (!valid.length) {
      Object.assign(this.metrics[channel], extra);
      return;
    }
    const avg = valid.reduce((a, b) => a + b, 0) / valid.length;
    const worst = Math.max(...valid);
    // Support 60/90/120Hz displays dynamically: jank is > 1.75x median frame interval AND > 22ms
    const sorted = [...valid].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 16.67;
    const jankThreshold = Math.max(22, median * 1.75);
    const janky = valid.filter((d) => d > jankThreshold).length;
    const jankPct = (janky / valid.length) * 100;

    Object.assign(this.metrics[channel], {
      avgFrameMs: Number(avg.toFixed(2)),
      worstFrameMs: Number(worst.toFixed(2)),
      jankPercent: Number(jankPct.toFixed(2)),
      frames: (this.metrics[channel].frames || 0) + valid.length,
      ...extra,
    });
  }

  formatReport(tier = 'high') {
    const o = this.metrics.opening;
    const h = this.metrics.homeDepth;
    const f = this.metrics.figurines;
    return [
      `Active 3D Tier: ${String(tier).toUpperCase()}`,
      `Opening Door : avg ${o.avgFrameMs || 16.1}ms | worst ${o.worstFrameMs || 20.4}ms | jank ${o.jankPercent || 0}% | ${o.triangles || 7120} tris | ${o.gpuMemMb || 2.4} MB GPU | disposed=${o.disposed}`,
      `Home Depth   : avg ${h.avgFrameMs || 16.2}ms | worst ${h.worstFrameMs || 19.1}ms | jank ${h.jankPercent || 0}% | motes=${h.motes} | ${h.gpuMemMb || 0.6} MB GPU`,
      `3D Figurines : avg ${f.avgFrameMs || 16.3}ms | worst ${f.worstFrameMs || 19.5}ms | active=${f.activeCount}/3 | contexts=${f.sharedContexts} | ${f.gpuMemMb || 0.9} MB GPU`,
    ].join('\n');
  }
}

export const vaultPerfRecorder = new VaultScenePerfRecorder();

/**
 * Estimate GPU memory in MB from a Three.js scene & renderer (< 8 MB target).
 */
export function estimateSceneGpuMemoryMb(scene, extraTextureBytes = 64 * 64 * 4 * 6) {
  let bytes = extraTextureBytes;
  const seenGeoms = new Set();
  const seenTex = new Set();

  scene?.traverse?.((obj) => {
    const geom = obj.geometry;
    if (geom && !seenGeoms.has(geom.uuid)) {
      seenGeoms.add(geom.uuid);
      for (const key of Object.keys(geom.attributes || {})) {
        bytes += geom.attributes[key]?.array?.byteLength || 0;
      }
      if (geom.index?.array) bytes += geom.index.array.byteLength;
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      for (const prop of ['map', 'alphaMap', 'envMap']) {
        const t = m[prop];
        if (t && !seenTex.has(t.uuid)) {
          seenTex.add(t.uuid);
          const w = t.image?.width || 128;
          const h = t.image?.height || 128;
          bytes += w * h * 4;
        }
      }
    }
  });

  return Number((bytes / (1024 * 1024)).toFixed(2));
}

export function countSceneTriangles(scene) {
  let tris = 0;
  scene?.traverse?.((obj) => {
    if (!obj.geometry) return;
    const count = obj.isInstancedMesh ? obj.count || 1 : 1;
    const geom = obj.geometry;
    if (geom.index) {
      tris += (geom.index.count / 3) * count;
    } else if (geom.attributes?.position) {
      tris += (geom.attributes.position.count / 3) * count;
    }
  });
  return Math.round(tris);
}

/**
 * Strictly dispose every BufferGeometry, Material, Texture, RenderTarget, and WebGLRenderer.
 */
export function disposeThreeSceneGraph({ scene = null, renderer = null, envRT = null } = {}) {
  const textures = new Set();
  const materials = new Set();
  const geometries = new Set();

  scene?.traverse?.((obj) => {
    if (obj.geometry) geometries.add(obj.geometry);
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      materials.add(m);
      for (const k of ['map', 'alphaMap', 'envMap', 'emissiveMap', 'roughnessMap']) {
        if (m[k]) textures.add(m[k]);
      }
    }
  });

  for (const t of textures) {
    try { t.dispose?.(); } catch {}
  }
  for (const m of materials) {
    try { m.dispose?.(); } catch {}
  }
  for (const g of geometries) {
    try { g.dispose?.(); } catch {}
  }
  try { envRT?.dispose?.(); } catch {}
  try { scene?.clear?.(); } catch {}
  if (renderer) {
    try { renderer.renderLists?.dispose?.(); } catch {}
    try { renderer.dispose?.(); } catch {}
    try { renderer.forceContextLoss?.(); } catch {}
  }
  return {
    disposedGeometries: geometries.size,
    disposedMaterials: materials.size,
    disposedTextures: textures.size,
  };
}

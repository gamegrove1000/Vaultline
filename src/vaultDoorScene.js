/**
 * PART 2: Procedural Low-Poly 3D Vault Door Scene (Three.js, Zero External Models).
 * Palette: Cream (#F4ECE1), Beige (#DCCFBE), Deep Red (#8F2426), Warm Brass (#D9A44E), Deep Indigo-Black (#070914).
 * Geometry (< 10,000 triangles, well under 40,000 budget; GPU RAM < 3.5 MB, well under 8 MB budget):
 * - Heavy outer frame ring + left hinge assembly
 * - Thick bevelled door disc mounted on hinge pivot
 * - 12 radial locking bolts around the rim (individually retractable 40ms apart)
 * - Dial ring with 60 instanced tick marks (THREE.InstancedMesh)
 * - Six-spoke wheel with brass ball ends and deep-red keyhole hub
 * - Warm key light, cool rim light, procedural PMREM environment reflection map, additive glow planes
 */
import { getCappedPixelRatio } from './vaultCapability.js';
import { countSceneTriangles, estimateSceneGpuMemoryMb, disposeThreeSceneGraph } from './vaultPerfRecorder.js';

function createSoftGlowTexture(THREE, innerHex = '#ffdfa6', outerRgba = 'rgba(230,177,92,0)') {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, innerHex);
  grad.addColorStop(0.45, 'rgba(232, 174, 88, 0.35)');
  grad.addColorStop(1, outerRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function buildProceduralEnvMap(THREE, renderer) {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x0b0f22);

    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 6),
      new THREE.MeshBasicMaterial({ color: 0xffe4b8, side: THREE.DoubleSide })
    );
    warmPanel.position.set(3.5, 3.2, 4);
    warmPanel.lookAt(0, 0, 0);
    envScene.add(warmPanel);

    const coolPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 5),
      new THREE.MeshBasicMaterial({ color: 0x6c8cff, side: THREE.DoubleSide })
    );
    coolPanel.position.set(-4, -2, 3);
    coolPanel.lookAt(0, 0, 0);
    envScene.add(coolPanel);

    const rt = pmrem.fromScene(envScene, 0.04);
    warmPanel.geometry.dispose();
    warmPanel.material.dispose();
    coolPanel.geometry.dispose();
    coolPanel.material.dispose();
    pmrem.dispose();
    return rt;
  } catch {
    return null;
  }
}

export function buildVaultDoorGeometry(THREE, { tier = 'high' } = {}) {
  const segs = tier === 'high' ? 48 : 32;
  const scene = new THREE.Scene();

  // Materials in Vaultline brand colours (Cream, Beige, Deep Red #8F2426, Warm Brass, Indigo-Charcoal)
  const matFrameBeige = new THREE.MeshStandardMaterial({
    color: 0xdccfbe,
    metalness: 0.62,
    roughness: 0.34,
  });
  const matDoorCream = new THREE.MeshStandardMaterial({
    color: 0xf4ece1,
    metalness: 0.48,
    roughness: 0.36,
  });
  const matDeepRed = new THREE.MeshStandardMaterial({
    color: 0x8f2426,
    metalness: 0.38,
    roughness: 0.32,
  });
  const matWarmBrass = new THREE.MeshStandardMaterial({
    color: 0xd9a44e,
    metalness: 0.84,
    roughness: 0.22,
  });
  const matSteelBolt = new THREE.MeshStandardMaterial({
    color: 0xe6ddd0,
    metalness: 0.78,
    roughness: 0.24,
  });
  const matKeyholeDark = new THREE.MeshBasicMaterial({ color: 0x070914 });

  const rootGroup = new THREE.Group();
  scene.add(rootGroup);

  // 1. Heavy Outer Frame Ring & Recessed Portal
  const outerFrame = new THREE.Mesh(new THREE.TorusGeometry(1.34, 0.15, 20, segs), matFrameBeige);
  rootGroup.add(outerFrame);

  const innerJamb = new THREE.Mesh(
    new THREE.CylinderGeometry(1.25, 1.25, 0.26, segs, 1, true),
    matDeepRed
  );
  innerJamb.rotation.x = Math.PI / 2;
  innerJamb.position.z = -0.1;
  rootGroup.add(innerJamb);

  // Left Hinge Barrels
  for (const hy of [-0.62, 0.62]) {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.28, 14), matWarmBrass);
    barrel.position.set(-1.26, hy, 0.05);
    rootGroup.add(barrel);
  }

  // Additive Warm Spill Glow Behind Doorway (reveals as door swings open)
  const glowTex = createSoftGlowTexture(THREE);
  const spillGlowMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xffd58a,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const spillGlowPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 2.9), spillGlowMat);
  spillGlowPlane.position.z = -0.22;
  rootGroup.add(spillGlowPlane);

  // 2. Door Hinge Pivot at left edge (x = -1.20)
  const doorPivot = new THREE.Group();
  doorPivot.position.set(-1.2, 0, 0.02);
  rootGroup.add(doorPivot);

  const doorBody = new THREE.Group();
  doorBody.position.set(1.2, 0, 0); // local center back at (0,0,0)
  doorPivot.add(doorBody);

  // Thick Door Disc + Bevelled Brass Rim
  const doorDisc = new THREE.Mesh(new THREE.CylinderGeometry(1.16, 1.2, 0.2, segs), matDoorCream);
  doorDisc.rotation.x = Math.PI / 2;
  doorBody.add(doorDisc);

  const bevelRim = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.045, 14, segs), matWarmBrass);
  bevelRim.position.z = 0.09;
  doorBody.add(bevelRim);

  const innerCrimsonPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.84, 0.04, segs), matDeepRed);
  innerCrimsonPlate.rotation.x = Math.PI / 2;
  innerCrimsonPlate.position.z = 0.1;
  doorBody.add(innerCrimsonPlate);

  // 3. 12 Locking Bolts Around the Rim (retractable 1-by-1)
  const bolts = [];
  const boltGeom = new THREE.CylinderGeometry(0.044, 0.044, 0.34, 12);
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    const bolt = new THREE.Mesh(boltGeom, matSteelBolt);
    bolt.userData.angle = angle;
    bolt.userData.extendedRadius = 1.15;
    bolt.userData.retractedRadius = 0.92;
    bolt.rotation.z = angle - Math.PI / 2;
    bolt.position.set(Math.cos(angle) * 1.15, Math.sin(angle) * 1.15, 0.01);
    doorBody.add(bolt);
    bolts.push(bolt);
  }

  // 4. Dial Ring with 60 Instanced Tick Marks
  const dialGroup = new THREE.Group();
  dialGroup.position.z = 0.13;
  doorBody.add(dialGroup);

  const dialRingMesh = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.042, 12, segs), matFrameBeige);
  dialGroup.add(dialRingMesh);

  const tickCount = 60;
  const tickGeom = new THREE.BoxGeometry(0.014, 0.055, 0.018);
  const tickInstanced = new THREE.InstancedMesh(tickGeom, matWarmBrass, tickCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < tickCount; i += 1) {
    const a = (i / tickCount) * Math.PI * 2;
    const major = i % 5 === 0 ? 1.35 : 1.0;
    dummy.position.set(Math.cos(a) * 0.68, Math.sin(a) * 0.68, 0.032);
    dummy.rotation.set(0, 0, a - Math.PI / 2);
    dummy.scale.set(1, major, 1);
    dummy.updateMatrix();
    tickInstanced.setMatrixAt(i, dummy.matrix);
  }
  tickInstanced.instanceMatrix.needsUpdate = true;
  dialGroup.add(tickInstanced);

  // 5. Six-Spoke Wheel with Ball Ends & Keyhole Hub
  const wheelGroup = new THREE.Group();
  wheelGroup.position.z = 0.22;
  doorBody.add(wheelGroup);

  const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.026, 12, 36), matWarmBrass);
  wheelGroup.add(wheelRim);

  const spokeGeom = new THREE.CylinderGeometry(0.02, 0.02, 0.52, 10);
  const ballGeom = new THREE.SphereGeometry(0.052, 12, 12);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const spoke = new THREE.Mesh(spokeGeom, matWarmBrass);
    spoke.rotation.z = a - Math.PI / 2;
    spoke.position.set(Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0);
    wheelGroup.add(spoke);

    const ball = new THREE.Mesh(ballGeom, matWarmBrass);
    ball.position.set(Math.cos(a) * 0.53, Math.sin(a) * 0.53, 0);
    wheelGroup.add(ball);
  }

  // Central Hub & Keyhole (matching Vaultline Logo!)
  const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.08, 24), matDeepRed);
  hubCap.rotation.x = Math.PI / 2;
  wheelGroup.add(hubCap);

  const hubBrassRing = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.018, 10, 24), matWarmBrass);
  hubBrassRing.position.z = 0.04;
  wheelGroup.add(hubBrassRing);

  const keyholeTop = new THREE.Mesh(new THREE.CircleGeometry(0.032, 16), matKeyholeDark);
  keyholeTop.position.set(0, 0.024, 0.043);
  wheelGroup.add(keyholeTop);

  const keyholeSlot = new THREE.Mesh(new THREE.PlaneGeometry(0.032, 0.068), matKeyholeDark);
  keyholeSlot.position.set(0, -0.022, 0.043);
  wheelGroup.add(keyholeSlot);

  // Additive Travelling Light Glint Plane across Door Face
  const glintMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xfff3dc,
    transparent: true,
    opacity: 0.18,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glintPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 2.2), glintMat);
  glintPlane.rotation.z = 0.42;
  glintPlane.position.set(-1.3, 0, 0.28);
  doorBody.add(glintPlane);

  // Lights: Warm Key Light + Cool Rim Light + Soft Fill
  const keyLight = new THREE.DirectionalLight(0xffe4b8, 2.4);
  keyLight.position.set(2.8, 3.1, 4.2);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x7ca2ff, 1.45);
  rimLight.position.set(-3.4, -2.2, 2.2);
  scene.add(rimLight);

  const ambientFill = new THREE.AmbientLight(0x2a2f4a, 1.15);
  scene.add(ambientFill);

  const triangles = countSceneTriangles(scene);

  return {
    scene,
    rootGroup,
    doorPivot,
    dialGroup,
    wheelGroup,
    bolts,
    glintPlane,
    spillGlowMat,
    triangles,
    setBoltExtension(boltIndex, t) {
      // t = 1 extended (locked), t = 0 retracted (unlocked)
      const b = bolts[boltIndex];
      if (!b) return;
      const clamped = Math.max(0, Math.min(1, t));
      const r = b.userData.retractedRadius + (b.userData.extendedRadius - b.userData.retractedRadius) * clamped;
      const a = b.userData.angle;
      b.position.x = Math.cos(a) * r;
      b.position.y = Math.sin(a) * r;
    },
  };
}

export function createVaultDoorWebGLController(THREE, canvas, { tier = 'high' } = {}) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: tier === 'high',
    alpha: true,
    powerPreference: 'high-performance',
  });
  const dpr = getCappedPixelRatio(tier);
  renderer.setPixelRatio(dpr);
  const w = canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 390);
  const h = canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 800);
  renderer.setSize(w, h, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const camera = new THREE.PerspectiveCamera(38, w / Math.max(1, h), 0.1, 25);
  camera.position.set(0, 0, 4.55);

  const rig = buildVaultDoorGeometry(THREE, { tier });
  const envRT = buildProceduralEnvMap(THREE, renderer);
  if (envRT) rig.scene.environment = envRT.texture;

  const gpuMemMb = estimateSceneGpuMemoryMb(rig.scene);
  let disposed = false;

  const onResize = () => {
    if (disposed) return;
    const nw = canvas.clientWidth || window.innerWidth || 390;
    const nh = canvas.clientHeight || window.innerHeight || 800;
    camera.aspect = nw / Math.max(1, nh);
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh, false);
  };
  if (typeof window !== 'undefined') window.addEventListener('resize', onResize, { passive: true });

  return {
    rig,
    camera,
    renderer,
    triangles: rig.triangles,
    gpuMemMb,
    render() {
      if (disposed) return;
      renderer.render(rig.scene, camera);
    },
    dispose() {
      if (disposed) return { alreadyDisposed: true };
      disposed = true;
      if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
      return disposeThreeSceneGraph({ scene: rig.scene, renderer, envRT });
    },
  };
}

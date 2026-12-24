/**
 * PART 1 & PART 2: Procedural Low-Poly 3D Vault Door Scene (Three.js, Zero External Models).
 *
 * Orientation & Responsive Fit Guarantees:
 * - Front face normal points strictly toward +Z (0, 0, +1) at rest: completely FACE-ON like the Vaultline logo.
 * - Door disc thickness is ~0.183 of its radius (radius 1.20, thickness 0.22 — substantial, never razor-thin).
 * - Camera sits on +Z looking at (0, 0, 0) with a 38° vertical FOV (within 35°–40° spec).
 * - Responsive camera distance `computeResponsiveCameraZ` fits the full outer frame diameter (2.96 units)
 *   to ~80% of viewport width in portrait and ~70% of viewport height in landscape on every phone/tablet,
 *   recomputing live on resize and rotation.
 * - Includes procedural hooks for Part 2 single-timeline choreography:
 *   * 720° wheel spin + rotational spoke motion-blur trails + counter-rotating 60-tick dial ring
 *   * Inward mechanism collapse (spokes shorten, rim shrinks, ball ends slide in, hub sinks, dial ticks fade)
 *   * Additive hub shockwave ring + 24-mote radial dust puff
 *   * 12 radial locking bolts (retracting 35ms apart)
 *   * Left-hinge inward door swing + blooming warm interior portal, light shafts & drifting portal dust motes
 */
import { getCappedPixelRatio } from './vaultCapability.js';
import { countSceneTriangles, estimateSceneGpuMemoryMb, disposeThreeSceneGraph } from './vaultPerfRecorder.js';

export const DOOR_OUTER_RADIUS = 1.48; // Total outer frame radius (diameter = 2.96)
export const DOOR_DISC_RADIUS = 1.20;
export const DOOR_DISC_THICKNESS = 0.22; // 0.22 / 1.20 = 0.183 (~0.18 of radius)
export const DOOR_CAMERA_FOV_DEG = 38;

/**
 * Compute camera +Z distance so the entire round vault door (diameter = 2 * outerRadius)
 * occupies ~80% of viewport width in portrait and ~70% of viewport height in landscape.
 */
export function computeResponsiveCameraZ(
  width,
  height,
  fovDeg = DOOR_CAMERA_FOV_DEG,
  outerRadius = DOOR_OUTER_RADIUS
) {
  const safeW = Math.max(1, Number(width) || 390);
  const safeH = Math.max(1, Number(height) || 844);
  const aspect = safeW / safeH;
  const tanHalfFov = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);

  if (aspect < 1) {
    // Portrait: whole door = 80% of screen width (and never taller than 70% of screen height)
    const zForWidth80 = (outerRadius / 0.80) / (tanHalfFov * aspect);
    const zForHeight70 = (outerRadius / 0.70) / tanHalfFov;
    return Math.max(zForWidth80, zForHeight70);
  }

  // Landscape: whole door = 70% of screen height (and never wider than 80% of screen width)
  const zForHeight70 = (outerRadius / 0.70) / tanHalfFov;
  const zForWidth80 = (outerRadius / 0.80) / (tanHalfFov * aspect);
  return Math.max(zForHeight70, zForWidth80);
}

function createSoftGlowTexture(THREE, innerHex = '#fff2d6', midRgba = 'rgba(232, 174, 88, 0.42)', outerRgba = 'rgba(230,177,92,0)') {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(64, 64, 3, 64, 64, 64);
  grad.addColorStop(0, innerHex);
  grad.addColorStop(0.45, midRgba);
  grad.addColorStop(1, outerRgba);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createRingShockwaveTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(64, 64, 18, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255, 240, 205, 0)');
  grad.addColorStop(0.55, 'rgba(230, 177, 92, 0.12)');
  grad.addColorStop(0.76, 'rgba(255, 238, 198, 0.92)');
  grad.addColorStop(0.92, 'rgba(230, 177, 92, 0.25)');
  grad.addColorStop(1, 'rgba(230, 177, 92, 0)');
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
    envScene.background = new THREE.Color(0x0d1124);

    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 6),
      new THREE.MeshBasicMaterial({ color: 0xffe6bd, side: THREE.DoubleSide })
    );
    warmPanel.position.set(3.4, 3.1, 4.2);
    warmPanel.lookAt(0, 0, 0);
    envScene.add(warmPanel);

    const coolPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 5),
      new THREE.MeshBasicMaterial({ color: 0x6f90ff, side: THREE.DoubleSide })
    );
    coolPanel.position.set(-3.8, -2.1, 3.2);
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

  // Brand PBR materials (Cream #F4ECE1, Beige #DCCFBE, Deep Red #8F2426, Warm Brass #D9A44E)
  const matFrameBeige = new THREE.MeshStandardMaterial({
    color: 0xdccfbe,
    metalness: 0.58,
    roughness: 0.34,
  });
  const matDoorCream = new THREE.MeshStandardMaterial({
    color: 0xf4ece1,
    metalness: 0.42,
    roughness: 0.36,
  });
  const matDeepRed = new THREE.MeshStandardMaterial({
    color: 0x8f2426,
    metalness: 0.36,
    roughness: 0.32,
  });
  const matWarmBrass = new THREE.MeshStandardMaterial({
    color: 0xd9a44e,
    metalness: 0.82,
    roughness: 0.23,
  });
  const matTickBrass = new THREE.MeshStandardMaterial({
    color: 0xe6b15c,
    metalness: 0.8,
    roughness: 0.25,
    transparent: true,
    opacity: 1.0,
  });
  const matSteelBolt = new THREE.MeshStandardMaterial({
    color: 0xe8dfd2,
    metalness: 0.78,
    roughness: 0.24,
  });
  const matKeyholeDark = new THREE.MeshBasicMaterial({ color: 0x070914 });

  // Root group starts strictly face-on: front normal = (0, 0, +1)
  const rootGroup = new THREE.Group();
  rootGroup.rotation.set(0, 0, 0);
  scene.add(rootGroup);

  // 1. Heavy Outer Frame Ring (Torus lies in XY plane with normal +Z by default)
  // Major radius 1.34 + tube 0.14 = 1.48 outer radius
  const outerFrame = new THREE.Mesh(new THREE.TorusGeometry(1.34, 0.14, 20, segs), matFrameBeige);
  rootGroup.add(outerFrame);

  const outerBrassTrim = new THREE.Mesh(new THREE.TorusGeometry(1.24, 0.032, 12, segs), matWarmBrass);
  outerBrassTrim.position.z = 0.08;
  rootGroup.add(outerBrassTrim);

  // Deep Portal Chamber Wall (Cylinder axis rotated X by PI/2 so tunnel runs along Z)
  const innerJamb = new THREE.Mesh(
    new THREE.CylinderGeometry(1.23, 1.23, 0.42, segs, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x24161e, metalness: 0.4, roughness: 0.6, side: THREE.DoubleSide })
  );
  innerJamb.rotation.x = Math.PI / 2;
  innerJamb.position.z = -0.20;
  rootGroup.add(innerJamb);

  // Left Hinge Barrels (vertical pin along Y at x = -1.28)
  for (const hy of [-0.58, 0.58]) {
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.28, 14), matWarmBrass);
    barrel.position.set(-1.28, hy, 0.05);
    rootGroup.add(barrel);
  }

  // Warm Interior Portal Core & Blooming Light Shafts Behind the Doorway (z < 0)
  const glowTex = createSoftGlowTexture(THREE);
  const portalCoreMat = new THREE.MeshBasicMaterial({
    color: 0xfff4de,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const portalCoreDisc = new THREE.Mesh(new THREE.CircleGeometry(1.21, segs), portalCoreMat);
  portalCoreDisc.position.z = -0.14;
  rootGroup.add(portalCoreDisc);

  const spillGlowMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xffd996,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const spillGlowPlane = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), spillGlowMat);
  spillGlowPlane.position.z = -0.10;
  rootGroup.add(spillGlowPlane);

  // Blooming Light Shafts (3 angled additive rays spilling from the open vault portal)
  const shaftGroup = new THREE.Group();
  shaftGroup.position.z = -0.05;
  rootGroup.add(shaftGroup);
  const shaftMats = [];
  for (const cfg of [
    { angle: -0.28, x: -0.15, w: 0.85, h: 3.2 },
    { angle: 0.04, x: 0.05, w: 1.15, h: 3.5 },
    { angle: 0.32, x: 0.22, w: 0.8, h: 3.1 },
  ]) {
    const sMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      color: 0xffe6b3,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(cfg.w, cfg.h), sMat);
    shaft.position.set(cfg.x, 0.05, 0);
    shaft.rotation.z = cfg.angle;
    shaftGroup.add(shaft);
    shaftMats.push(sMat);
  }

  // Drifting Portal Dust Motes inside the warm light
  const portalMoteCount = tier === 'high' ? 36 : 18;
  const portalMotePositions = new Float32Array(portalMoteCount * 3);
  const portalMoteSeeds = [];
  for (let i = 0; i < portalMoteCount; i += 1) {
    const r = Math.sqrt(Math.random()) * 1.05;
    const a = Math.random() * Math.PI * 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    const z = -0.12 + Math.random() * 0.65;
    portalMotePositions[i * 3] = x;
    portalMotePositions[i * 3 + 1] = y;
    portalMotePositions[i * 3 + 2] = z;
    portalMoteSeeds.push({ x, y, z, phase: i * 1.37 });
  }
  const portalMoteGeom = new THREE.BufferGeometry();
  portalMoteGeom.setAttribute('position', new THREE.BufferAttribute(portalMotePositions, 3));
  const portalMoteMat = new THREE.PointsMaterial({
    color: 0xfff0cc,
    size: 0.048,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const portalMotes = new THREE.Points(portalMoteGeom, portalMoteMat);
  rootGroup.add(portalMotes);

  // 2. Door Hinge Pivot at left edge (x = -1.24).
  // Swings INWARD-LEFT (+Y rotation) so the open door moves into -Z away from the camera,
  // never swinging its side edge into the camera lens!
  const doorPivot = new THREE.Group();
  doorPivot.position.set(-1.24, 0, 0.0);
  doorPivot.rotation.set(0, 0, 0);
  rootGroup.add(doorPivot);

  const doorBody = new THREE.Group();
  doorBody.position.set(1.24, 0, 0); // Restores door center to world (0, 0, 0) when closed!
  doorPivot.add(doorBody);

  // Thick Door Disc: radius 1.20, thickness 0.22 (~0.183 of radius), rotated X by PI/2 so face normal = +Z!
  const doorDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(DOOR_DISC_RADIUS - 0.02, DOOR_DISC_RADIUS, DOOR_DISC_THICKNESS, segs),
    matDoorCream
  );
  doorDisc.rotation.x = Math.PI / 2;
  doorBody.add(doorDisc);

  const bevelRim = new THREE.Mesh(new THREE.TorusGeometry(1.16, 0.046, 14, segs), matWarmBrass);
  bevelRim.position.z = DOOR_DISC_THICKNESS * 0.5; // +0.11
  doorBody.add(bevelRim);

  // Deep-red Vaultline medallion face plate
  const innerCrimsonPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.86, 0.04, segs), matDeepRed);
  innerCrimsonPlate.rotation.x = Math.PI / 2;
  innerCrimsonPlate.position.z = 0.105;
  doorBody.add(innerCrimsonPlate);

  // Recessed central mechanism well (visible as mechanism collapses inward)
  const hubWell = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.03, 28), matKeyholeDark);
  hubWell.rotation.x = Math.PI / 2;
  hubWell.position.z = 0.116;
  doorBody.add(hubWell);

  // 3. 12 Radial Locking Bolts Around the Rim
  const bolts = [];
  const boltGeom = new THREE.CylinderGeometry(0.045, 0.045, 0.34, 12);
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    const bolt = new THREE.Mesh(boltGeom, matSteelBolt);
    bolt.userData.angle = angle;
    bolt.userData.extendedRadius = 1.18;
    bolt.userData.retractedRadius = 0.90;
    bolt.rotation.z = angle - Math.PI / 2;
    bolt.position.set(Math.cos(angle) * 1.18, Math.sin(angle) * 1.18, 0.01);
    doorBody.add(bolt);
    bolts.push(bolt);
  }

  // 4. Dial Ring with 60 Instanced Tick Marks (counter-rotates & fades ticks on collapse)
  const dialGroup = new THREE.Group();
  dialGroup.position.z = 0.135;
  doorBody.add(dialGroup);

  const dialRingMesh = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.04, 12, segs), matFrameBeige);
  dialGroup.add(dialRingMesh);

  const tickCount = 60;
  const tickGeom = new THREE.BoxGeometry(0.016, 0.058, 0.02);
  const tickInstanced = new THREE.InstancedMesh(tickGeom, matTickBrass, tickCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < tickCount; i += 1) {
    const a = (i / tickCount) * Math.PI * 2;
    const major = i % 5 === 0 ? 1.38 : 1.0;
    dummy.position.set(Math.cos(a) * 0.68, Math.sin(a) * 0.68, 0.028);
    dummy.rotation.set(0, 0, a - Math.PI / 2);
    dummy.scale.set(1, major, 1);
    dummy.updateMatrix();
    tickInstanced.setMatrixAt(i, dummy.matrix);
  }
  tickInstanced.instanceMatrix.needsUpdate = true;
  dialGroup.add(tickInstanced);

  // 5. Collapsible Six-Spoke Wheel with Ball Ends, Rotational Motion-Blur Trails & Keyhole Hub
  const wheelGroup = new THREE.Group();
  wheelGroup.position.z = 0.22;
  doorBody.add(wheelGroup);

  const wheelRim = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.028, 12, 36), matWarmBrass);
  wheelGroup.add(wheelRim);

  const trailMat = new THREE.MeshBasicMaterial({
    color: 0xf2c46d,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const spokes = [];
  const balls = [];
  const trails = [];
  const spokeGeom = new THREE.CylinderGeometry(0.022, 0.022, 0.52, 10);
  const ballGeom = new THREE.SphereGeometry(0.055, 12, 12);
  const trailGeom = new THREE.PlaneGeometry(0.44, 0.09);

  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const spoke = new THREE.Mesh(spokeGeom, matWarmBrass);
    spoke.userData.angle = a;
    spoke.rotation.z = a - Math.PI / 2;
    spoke.position.set(Math.cos(a) * 0.28, Math.sin(a) * 0.28, 0);
    wheelGroup.add(spoke);
    spokes.push(spoke);

    const ball = new THREE.Mesh(ballGeom, matWarmBrass);
    ball.userData.angle = a;
    ball.position.set(Math.cos(a) * 0.55, Math.sin(a) * 0.55, 0);
    wheelGroup.add(ball);
    balls.push(ball);

    // Faint rotational motion-blur trail lagging slightly behind each spoke during fast 720° spin
    const trailAngle = a - 0.16;
    const trail = new THREE.Mesh(trailGeom, trailMat);
    trail.rotation.z = trailAngle;
    trail.position.set(Math.cos(trailAngle) * 0.32, Math.sin(trailAngle) * 0.32, -0.01);
    wheelGroup.add(trail);
    trails.push(trail);
  }

  // Central Hub & Keyhole (matching Vaultline splash & logo!)
  const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.085, 24), matDeepRed);
  hubCap.rotation.x = Math.PI / 2;
  wheelGroup.add(hubCap);

  const hubBrassRing = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.02, 10, 24), matWarmBrass);
  hubBrassRing.position.z = 0.042;
  wheelGroup.add(hubBrassRing);

  const keyholeTop = new THREE.Mesh(new THREE.CircleGeometry(0.035, 18), matKeyholeDark);
  keyholeTop.position.set(0, 0.025, 0.045);
  wheelGroup.add(keyholeTop);

  const keyholeSlot = new THREE.Mesh(new THREE.PlaneGeometry(0.034, 0.072), matKeyholeDark);
  keyholeSlot.position.set(0, -0.024, 0.045);
  wheelGroup.add(keyholeSlot);

  // 6. Collapse Shockwave Ring + 24-Particle Hub Dust Puff
  const ringTex = createRingShockwaveTexture(THREE);
  const shockwaveMat = new THREE.MeshBasicMaterial({
    map: ringTex,
    color: 0xffe4a8,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shockwaveRing = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), shockwaveMat);
  shockwaveRing.position.z = 0.24;
  doorBody.add(shockwaveRing);

  const puffCount = 24;
  const puffPositions = new Float32Array(puffCount * 3);
  const puffDirs = [];
  for (let i = 0; i < puffCount; i += 1) {
    const a = (i / puffCount) * Math.PI * 2 + (i % 3) * 0.08;
    const speed = 0.45 + (i % 5) * 0.12;
    puffDirs.push({ cos: Math.cos(a), sin: Math.sin(a), speed });
    puffPositions[i * 3] = Math.cos(a) * 0.12;
    puffPositions[i * 3 + 1] = Math.sin(a) * 0.12;
    puffPositions[i * 3 + 2] = 0.23;
  }
  const puffGeom = new THREE.BufferGeometry();
  puffGeom.setAttribute('position', new THREE.BufferAttribute(puffPositions, 3));
  const puffMat = new THREE.PointsMaterial({
    color: 0xf4ece1,
    size: 0.045,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const collapseDustPuff = new THREE.Points(puffGeom, puffMat);
  doorBody.add(collapseDustPuff);

  // 7. Additive Travelling Light Glint Plane across Door Face
  const glintMat = new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xfff5e0,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glintPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 2.4), glintMat);
  glintPlane.rotation.z = 0.38;
  glintPlane.position.set(-1.5, 0, 0.28);
  doorBody.add(glintPlane);

  // 8. Balanced Studio Vault Lighting (Face-On Clarity)
  const keyLight = new THREE.DirectionalLight(0xffe6bd, 2.35);
  keyLight.position.set(2.4, 2.8, 5.0);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x7ca2ff, 1.35);
  rimLight.position.set(-3.0, -2.0, 3.0);
  scene.add(rimLight);

  const frontFill = new THREE.DirectionalLight(0xf4ece1, 0.85);
  frontFill.position.set(0, 0.4, 5.5);
  scene.add(frontFill);

  const ambientFill = new THREE.AmbientLight(0x303654, 1.25);
  scene.add(ambientFill);

  const triangles = countSceneTriangles(scene);

  return {
    scene,
    rootGroup,
    doorPivot,
    doorBody,
    dialGroup,
    dialRingMesh,
    wheelGroup,
    wheelRim,
    bolts,
    spokes,
    balls,
    trails,
    glintPlane,
    glintMat,
    spillGlowMat,
    portalCoreMat,
    shaftMats,
    shockwaveRing,
    shockwaveMat,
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

    setSpinMotionBlur(intensity) {
      const v = Math.max(0, Math.min(1, intensity));
      trailMat.opacity = v * 0.38;
    },

    /**
     * Part 2 COLLAPSE (c = 0 intact, c = 1 fully collapsed into door face):
     * - Spokes shorten toward hub
     * - Wheel rim shrinks into hub
     * - Ball ends slide inward
     * - Hub sinks flush into door face
     * - Dial tick marks fade out & dial ring tightens slightly
     */
    setMechanismCollapse(c) {
      const p = Math.max(0, Math.min(1, c));
      const inv = 1 - p;

      // Spokes shorten & pull inward
      for (const spoke of spokes) {
        const a = spoke.userData.angle;
        const r = 0.07 + 0.21 * inv;
        spoke.scale.set(1, Math.max(0.14, inv), 1);
        spoke.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
      }

      // Ball ends slide into hub & shrink slightly
      for (const ball of balls) {
        const a = ball.userData.angle;
        const r = 0.14 + 0.41 * inv;
        const s = 0.38 + 0.62 * inv;
        ball.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
        ball.scale.set(s, s, s);
      }

      // Wheel rim shrinks into hub
      const rimScale = 0.34 + 0.66 * inv;
      wheelRim.scale.set(rimScale, rimScale, 1);

      // Entire wheel/hub assembly sinks flush into the door face
      wheelGroup.position.z = 0.22 - p * 0.175;

      // Dial tick marks fade out & dial ring tightens subtly
      matTickBrass.opacity = inv;
      tickInstanced.visible = inv > 0.01;
      const dialScale = 1 - p * 0.09;
      dialRingMesh.scale.set(dialScale, dialScale, 1);
    },

    /**
     * Shockwave ring & radial dust puff expanding from hub during COLLAPSE (p in 0..1).
     */
    setCollapseBurst(p) {
      const clamped = Math.max(0, Math.min(1, p));
      if (clamped <= 0.001 || clamped >= 0.999) {
        shockwaveMat.opacity = 0;
        puffMat.opacity = 0;
        return;
      }
      const ringScale = 0.18 + clamped * 1.35;
      shockwaveRing.scale.set(ringScale, ringScale, 1);
      shockwaveMat.opacity = Math.sin(clamped * Math.PI) * 0.72;

      const posAttr = puffGeom.getAttribute('position');
      for (let i = 0; i < puffCount; i += 1) {
        const d = puffDirs[i];
        const r = 0.12 + clamped * d.speed;
        posAttr.setXYZ(i, d.cos * r, d.sin * r, 0.23 + clamped * 0.08);
      }
      posAttr.needsUpdate = true;
      puffMat.opacity = Math.sin(clamped * Math.PI) * 0.65;
    },

    /**
     * Warm portal spill light, blooming shafts & drifting motes during OPEN & ENTER.
     */
    setPortalBloom(openP, timeSec = 0) {
      const p = Math.max(0, Math.min(1, openP));
      portalCoreMat.opacity = Math.min(1, p * 1.15);
      spillGlowMat.opacity = Math.min(0.95, p * 0.95);
      for (let i = 0; i < shaftMats.length; i += 1) {
        shaftMats[i].opacity = p * (0.28 + (i === 1 ? 0.16 : 0));
      }
      portalMoteMat.opacity = p * 0.75;
      if (p > 0.02) {
        const posAttr = portalMoteGeom.getAttribute('position');
        for (let i = 0; i < portalMoteCount; i += 1) {
          const s = portalMoteSeeds[i];
          posAttr.setXYZ(
            i,
            s.x + Math.sin(timeSec * 1.4 + s.phase) * 0.06,
            s.y + timeSec * 0.08,
            s.z
          );
        }
        posAttr.needsUpdate = true;
      }
    },

    resetToFaceOn() {
      rootGroup.rotation.set(0, 0, 0);
      doorPivot.rotation.set(0, 0, 0);
      wheelGroup.rotation.set(0, 0, 0);
      dialGroup.rotation.set(0, 0, 0);
      this.setSpinMotionBlur(0);
      this.setMechanismCollapse(0);
      this.setCollapseBurst(0);
      this.setPortalBloom(0, 0);
      for (let i = 0; i < 12; i += 1) this.setBoltExtension(i, 1);
    },
  };
}

function readViewportDimensions(canvas) {
  const parent = canvas?.parentElement;
  const pw = parent?.clientWidth || 0;
  const ph = parent?.clientHeight || 0;
  if (pw > 20 && ph > 20) return { w: pw, h: ph };
  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
    return { w: window.innerWidth, h: window.innerHeight };
  }
  return { w: canvas?.clientWidth || 390, h: canvas?.clientHeight || 844 };
}

export function createVaultDoorWebGLController(THREE, canvas, { tier = 'high' } = {}) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: tier === 'high',
    alpha: true,
    preserveDrawingBuffer: true, // Enables deterministic debug/Playwright frame capture
    powerPreference: 'high-performance',
  });
  const dpr = getCappedPixelRatio(tier);
  renderer.setPixelRatio(dpr);

  const initialSize = readViewportDimensions(canvas);
  renderer.setSize(initialSize.w, initialSize.h, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const camera = new THREE.PerspectiveCamera(
    DOOR_CAMERA_FOV_DEG,
    initialSize.w / Math.max(1, initialSize.h),
    0.1,
    35
  );
  let baseCameraZ = computeResponsiveCameraZ(initialSize.w, initialSize.h, DOOR_CAMERA_FOV_DEG, DOOR_OUTER_RADIUS);
  camera.position.set(0, 0, baseCameraZ);
  camera.lookAt(0, 0, 0);

  const rig = buildVaultDoorGeometry(THREE, { tier });
  rig.resetToFaceOn();
  const envRT = buildProceduralEnvMap(THREE, renderer);
  if (envRT) rig.scene.environment = envRT.texture;

  const gpuMemMb = estimateSceneGpuMemoryMb(rig.scene);
  let disposed = false;
  let currentWidth = initialSize.w;
  let currentHeight = initialSize.h;

  const updateViewportLayout = () => {
    if (disposed) return;
    const { w: nw, h: nh } = readViewportDimensions(canvas);
    currentWidth = nw;
    currentHeight = nh;
    camera.aspect = nw / Math.max(1, nh);
    camera.updateProjectionMatrix();
    baseCameraZ = computeResponsiveCameraZ(nw, nh, DOOR_CAMERA_FOV_DEG, DOOR_OUTER_RADIUS);
    renderer.setSize(nw, nh, false);
  };

  let resizeObs = null;
  if (typeof ResizeObserver !== 'undefined' && canvas?.parentElement) {
    resizeObs = new ResizeObserver(() => updateViewportLayout());
    resizeObs.observe(canvas.parentElement);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', updateViewportLayout, { passive: true });
    window.addEventListener('orientationchange', updateViewportLayout, { passive: true });
  }

  /**
   * Project 32 points around the front outer frame of the door into screen pixels
   * so tests & diagnostics can verify face-on aspect (width / height >= 0.90) and responsive fit.
   */
  function measureProjectedDoorBounds() {
    rig.scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const pt = new THREE.Vector3();

    for (let i = 0; i < 32; i += 1) {
      const a = (i / 32) * Math.PI * 2;
      pt.set(Math.cos(a) * DOOR_OUTER_RADIUS, Math.sin(a) * DOOR_OUTER_RADIUS, 0.08);
      pt.applyMatrix4(rig.doorBody.matrixWorld);
      pt.project(camera);
      const sx = ((pt.x + 1) * 0.5) * currentWidth;
      const sy = ((1 - pt.y) * 0.5) * currentHeight;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }

    const widthPx = Math.max(0, maxX - minX);
    const heightPx = Math.max(0, maxY - minY);
    return {
      widthPx: Number(widthPx.toFixed(2)),
      heightPx: Number(heightPx.toFixed(2)),
      ratio: heightPx > 0 ? Number((widthPx / heightPx).toFixed(4)) : 0,
      widthFraction: Number((widthPx / Math.max(1, currentWidth)).toFixed(4)),
      heightFraction: Number((heightPx / Math.max(1, currentHeight)).toFixed(4)),
      viewportWidth: currentWidth,
      viewportHeight: currentHeight,
    };
  }

  return {
    rig,
    camera,
    renderer,
    triangles: rig.triangles,
    gpuMemMb,
    getBaseCameraZ: () => baseCameraZ,
    updateViewportLayout,
    measureProjectedDoorBounds,
    render() {
      if (disposed) return;
      renderer.render(rig.scene, camera);
    },
    dispose() {
      if (disposed) return { alreadyDisposed: true };
      disposed = true;
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', updateViewportLayout);
        window.removeEventListener('orientationchange', updateViewportLayout);
      }
      return disposeThreeSceneGraph({ scene: rig.scene, renderer, envRT });
    },
  };
}

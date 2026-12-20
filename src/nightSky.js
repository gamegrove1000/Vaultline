/**
 * Reusable Night Sky background canvas:
 * - ~60 points on desktop, ~25 on mobile
 * - Warm off-white & a few champagne brass points drifting slowly
 * - Subtle hairline constellations between nearby points
 * - Gentle cursor repulsion on desktop only (disabled on touch)
 * - Capped at 30 fps, paused when tab is hidden, static if prefers-reduced-motion
 */
export function mountNightSky(container = document.body) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
    zIndex: '0',
  });

  const vignette = document.createElement('div');
  vignette.className = 'v-sky-vignette';

  const grain = document.createElement('div');
  grain.className = 'v-sky-grain';

  container.prepend(grain);
  container.prepend(vignette);
  container.prepend(canvas);

  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouch = window.matchMedia('(pointer: coarse)').matches;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let points = [];
  const cursor = { x: -9999, y: -9999, active: false };

  function createPoints() {
    const count = width < 768 ? 25 : 60;
    points = Array.from({ length: count }, (_, i) => {
      const isBrass = i % 7 === 0;
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.08 + Math.random() * 0.14; // Very slow drift
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        r: isBrass ? 1.5 : 1.1 + Math.random() * 0.6,
        color: isBrass ? '201, 169, 106' : '236, 232, 223',
        alpha: isBrass ? 0.34 : 0.18 + Math.random() * 0.16,
      };
    });
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    createPoints();
  }

  function drawFrame() {
    ctx.clearRect(0, 0, width, height);

    const maxDist = 130;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];

      // Subtle hairline connections
      for (let j = i + 1; j < points.length; j++) {
        const b = points[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < maxDist) {
          const lineAlpha = (1 - dist / maxDist) * 0.08;
          ctx.strokeStyle = `rgba(201, 169, 106, ${lineAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      ctx.fillStyle = `rgba(${a.color}, ${a.alpha})`;
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function step() {
    for (const p of points) {
      if (!isTouch && cursor.active) {
        const dx = p.x - cursor.x;
        const dy = p.y - cursor.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0 && dist < 110) {
          const force = (1 - dist / 110) * 0.35;
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }
      }

      p.x += p.vx;
      p.y += p.vy;

      if (p.x < -10) p.x = width + 10;
      if (p.x > width + 10) p.x = -10;
      if (p.y < -10) p.y = height + 10;
      if (p.y > height + 10) p.y = -10;
    }
  }

  resize();
  window.addEventListener('resize', resize);

  if (!isTouch) {
    window.addEventListener('mousemove', (e) => {
      cursor.x = e.clientX;
      cursor.y = e.clientY;
      cursor.active = true;
    });
    window.addEventListener('mouseleave', () => {
      cursor.active = false;
    });
  }

  if (reducedMotion) {
    drawFrame();
    return () => window.removeEventListener('resize', resize);
  }

  let rafId = null;
  let lastFrame = 0;
  const FRAME_INTERVAL = 1000 / 30; // Capped at 30 fps

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (document.hidden) return;
    if (now - lastFrame < FRAME_INTERVAL) return;
    lastFrame = now;
    step();
    drawFrame();
  }

  rafId = requestAnimationFrame(loop);

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
  };
}

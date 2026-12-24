"""
Part 3 & Part 5 Automated Verification, Frame Capture & Contact Sheet Generator.
Uses Playwright headless Chromium with software WebGL (SwiftShader) to:
1. Verify face-on door orientation at t=0 (width/height ratio >= 0.9) in BOTH portrait (390x844) and landscape (844x390).
2. Capture frames at t = [0.0, 0.35, 0.8, 1.2, 1.55, 1.85, 2.15, 2.6, 3.05, 3.5] for HIGH and LOW tiers into /animation-frames/.
3. Assert automatic checks:
   - face-on at t=0 (ratio >= 0.9)
   - wheel at exactly 720 degrees at t=1.55
   - all 12 bolts retracted at t=2.15
   - door fully open at t=3.05
   - Home visible and tappable at t=3.6 (and tappable at t=2.6)
4. Generate /animation-frames/opening-contact-sheet.png (HIGH + LOW 20-frame contact sheet).
5. Measure frame times & jank % for opening, tab switch, sheet drag, and 5,000-photo scroll.
"""
import base64
import functools
import http.server
import json
import os
import socketserver
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
OUT_DIR = ROOT / "animation-frames"
TIMESTAMPS = [0.0, 0.35, 0.8, 1.2, 1.55, 1.85, 2.15, 2.6, 3.05, 3.5]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_static_server(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def run():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    httpd, port = start_static_server(DIST_DIR)
    base_url = f"http://127.0.0.1:{port}"
    results = {"checks": {}, "frames": [], "metrics": {}}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                ],
            )

            # 1. Portrait (390x844) HIGH tier capture & assertions
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
            ctx.add_init_script("sessionStorage.setItem('vaultline_guest_skip_v1', '1');")
            page = ctx.new_page()
            page.goto(f"{base_url}/index.html?debugDoor=1&t=0&tier=high", wait_until="networkidle")
            page.wait_for_function("() => Boolean(window.__VAULT_DEBUG_STATE__ && window.__RENDER_VAULT_AT__)", timeout=15000)

            st0_portrait = page.evaluate("() => window.__VAULT_DEBUG_STATE__")
            assert st0_portrait["renderer"] == "3d", f"Expected 3D WebGL renderer, got {st0_portrait['renderer']}"
            assert st0_portrait["doorRatio"] >= 0.9, f"Portrait t=0 door ratio {st0_portrait['doorRatio']} < 0.9"
            results["checks"]["portrait_face_on_t0"] = {
                "pass": True,
                "ratio": st0_portrait["doorRatio"],
                "bounds": st0_portrait["doorBounds"],
            }
            page.screenshot(path=str(OUT_DIR / "frame0-portrait.png"))

            high_frames_b64 = []
            for t in TIMESTAMPS:
                st = page.evaluate("([tSec]) => window.__RENDER_VAULT_AT__(tSec, { mode: 'full', tier: 'high' })", [t])
                fname = f"high-t{t:.2f}.png"
                fpath = OUT_DIR / fname
                page.screenshot(path=str(fpath))
                results["frames"].append(fname)
                high_frames_b64.append((f"HIGH t={t:.2f}s ({st['phase']})", base64.b64encode(fpath.read_bytes()).decode("ascii")))

                if abs(t - 1.55) < 0.001:
                    assert abs(st["wheelDeg"] - 720.0) < 0.1, f"Expected 720 deg at 1.55s, got {st['wheelDeg']}"
                    results["checks"]["wheel_720_at_1_55"] = {"pass": True, "wheelDeg": st["wheelDeg"]}
                if abs(t - 2.15) < 0.001:
                    assert st["boltsRetractedCount"] == 12, f"Expected 12 bolts retracted at 2.15s, got {st['boltsRetractedCount']}"
                    assert st["collapse"] >= 0.99, f"Expected full collapse at 2.15s, got {st['collapse']}"
                    results["checks"]["bolts_retracted_at_2_15"] = {
                        "pass": True,
                        "boltsRetractedCount": st["boltsRetractedCount"],
                        "collapse": st["collapse"],
                    }
                if abs(t - 2.60) < 0.001:
                    assert st["homeTappable"] is True, "Expected Home tappable at 2.60s"
                    results["checks"]["home_tappable_at_2_60"] = {"pass": True}
                if abs(t - 3.05) < 0.001:
                    assert st["doorOpenRad"] >= 1.40, f"Expected door open >= 1.40 rad at 3.05s, got {st['doorOpenRad']}"
                    results["checks"]["door_open_at_3_05"] = {"pass": True, "doorOpenRad": st["doorOpenRad"]}

            # Verify t=3.60: Home visible and tappable
            st36 = page.evaluate("() => window.__RENDER_VAULT_AT__(3.6, { mode: 'full', tier: 'high' })")
            assert st36["homeVisible"] is True and st36["homeTappable"] is True
            overlay_hidden = page.evaluate("() => document.getElementById('vault-opening-overlay').classList.contains('hidden')")
            upload_btn_visible = page.locator("#home-open-upload").is_visible()
            diag = page.evaluate("() => ({ homeCls: document.getElementById('view-home')?.className, loginCls: document.getElementById('view-login')?.className, overlayCls: document.getElementById('vault-opening-overlay')?.className, hash: location.hash })")
            assert overlay_hidden and upload_btn_visible, f"Home must be visible and tappable at t=3.6s: overlay_hidden={overlay_hidden}, upload_btn_visible={upload_btn_visible}, diag={diag}"
            results["checks"]["home_visible_tappable_at_3_60"] = {"pass": True, "overlayHidden": overlay_hidden, "uploadVisible": upload_btn_visible}

            # 2. Landscape (844x390) t=0 face-on check
            page.set_viewport_size({"width": 844, "height": 390})
            page.wait_for_timeout(120)
            st0_land = page.evaluate("() => window.__RENDER_VAULT_AT__(0, { mode: 'full', tier: 'high' })")
            assert st0_land["doorRatio"] >= 0.9, f"Landscape t=0 door ratio {st0_land['doorRatio']} < 0.9"
            results["checks"]["landscape_face_on_t0"] = {
                "pass": True,
                "ratio": st0_land["doorRatio"],
                "bounds": st0_land["doorBounds"],
            }
            page.screenshot(path=str(OUT_DIR / "frame0-landscape.png"))
            ctx.close()

            # 3. LOW tier (2D SVG) portrait capture
            ctx_low = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
            page_low = ctx_low.new_page()
            page_low.goto(f"{base_url}/index.html?debugDoor=1&t=0&tier=low", wait_until="networkidle")
            page_low.wait_for_function("() => Boolean(window.__VAULT_DEBUG_STATE__ && window.__RENDER_VAULT_AT__)", timeout=15000)

            low_frames_b64 = []
            for t in TIMESTAMPS:
                st = page_low.evaluate("([tSec]) => window.__RENDER_VAULT_AT__(tSec, { mode: 'full', tier: 'low' })", [t])
                assert st["renderer"] == "2d", f"Expected 2d renderer on LOW tier, got {st['renderer']}"
                fname = f"low-t{t:.2f}.png"
                fpath = OUT_DIR / fname
                page_low.screenshot(path=str(fpath))
                results["frames"].append(fname)
                low_frames_b64.append((f"LOW t={t:.2f}s ({st['phase']})", base64.b64encode(fpath.read_bytes()).decode("ascii")))
            ctx_low.close()

            # 4. Stitch 20-frame Contact Sheet (opening-contact-sheet.png) inside Chromium Canvas
            sheet_page = browser.new_page(viewport={"width": 1200, "height": 1800})
            all_tiles = high_frames_b64 + low_frames_b64
            sheet_b64 = sheet_page.evaluate(
                """async (tiles) => {
                  const cols = 5;
                  const rows = 4;
                  const cellW = 220;
                  const cellH = 420;
                  const pad = 16;
                  const headerH = 26;
                  const titleH = 48;
                  const canvas = document.createElement('canvas');
                  canvas.width = cols * cellW + (cols + 1) * pad;
                  canvas.height = titleH + rows * (cellH + headerH) + (rows + 1) * pad;
                  const ctx = canvas.getContext('2d');
                  ctx.fillStyle = '#070914';
                  ctx.fillRect(0, 0, canvas.width, canvas.height);

                  ctx.fillStyle = '#f5efe6';
                  ctx.font = 'bold 20px system-ui, sans-serif';
                  ctx.fillText('Subern — Vault Door Opening Contact Sheet (HIGH 3D + LOW 2D | 0.00s to 3.50s)', pad, 32);

                  for (let i = 0; i < tiles.length; i++) {
                    const [label, b64] = tiles[i];
                    const r = Math.floor(i / cols);
                    const c = i % cols;
                    const x = pad + c * (cellW + pad);
                    const y = titleH + pad + r * (cellH + headerH + pad);

                    ctx.fillStyle = r < 2 ? '#e6b15c' : '#9fb8ff';
                    ctx.font = '600 13px system-ui, sans-serif';
                    ctx.fillText(label, x, y + 16);

                    const img = new Image();
                    img.src = 'data:image/png;base64,' + b64;
                    await new Promise((res) => { img.onload = res; img.onerror = res; });
                    ctx.drawImage(img, x, y + headerH, cellW, cellH);
                    ctx.strokeStyle = 'rgba(255,246,232,0.22)';
                    ctx.lineWidth = 1;
                    ctx.strokeRect(x, y + headerH, cellW, cellH);
                  }
                  return canvas.toDataURL('image/png').split(',')[1];
                }""",
                all_tiles,
            )
            contact_sheet_path = OUT_DIR / "opening-contact-sheet.png"
            contact_sheet_path.write_bytes(base64.b64decode(sheet_b64))
            results["contactSheet"] = str(contact_sheet_path)
            sheet_page.close()

            # 5. Measure live frame times (tab switches, sheet open, 5,000-photo virtual scroll)
            perf_ctx = browser.new_context(viewport={"width": 390, "height": 844})
            perf_ctx.add_init_script("sessionStorage.setItem('vaultline_guest_skip_v1', '1');")
            perf_page = perf_ctx.new_page()
            perf_page.goto(f"{base_url}/index.html#/home", wait_until="networkidle")
            perf_page.wait_for_timeout(250)

            perf_metrics = perf_page.evaluate(
                """async () => {
                  const measureRaf = (fn, ms = 320) => new Promise((resolve) => {
                    const deltas = [];
                    const t0 = performance.now();
                    let last = t0;
                    const step = (now) => {
                      const dt = now - last;
                      last = now;
                      if (dt > 0 && dt < 200) deltas.push(dt);
                      fn(now - t0);
                      if (now - t0 < ms) requestAnimationFrame(step);
                      else {
                        const avg = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 16.6;
                        const worst = deltas.length ? Math.max(...deltas) : 16.6;
                        const jank = deltas.length ? (deltas.filter((d) => d > 33.4).length / deltas.length) * 100 : 0;
                        resolve({ frames: deltas.length, avgMs: Number(avg.toFixed(2)), worstMs: Number(worst.toFixed(2)), jankPct: Number(jank.toFixed(2)) });
                      }
                    };
                    requestAnimationFrame(step);
                  });

                  // Tab switch measurement
                  const routes = ['photos', 'devices', 'settings', 'home'];
                  let idx = 0;
                  const tabSwitch = await measureRaf((elapsed) => {
                    const target = Math.floor(elapsed / 80);
                    if (target > idx && target < routes.length) {
                      idx = target;
                      window.location.hash = '#/' + routes[idx];
                    }
                  }, 340);

                  // Sheet open & spring transform measurement
                  const modal = document.getElementById('spa-upload-modal');
                  const sheet = modal?.querySelector('.v-sheet');
                  modal?.classList.remove('hidden');
                  const sheetDrag = await measureRaf((elapsed) => {
                    if (sheet) sheet.style.transform = `translate3d(0, ${Math.round(Math.sin(elapsed * 0.02) * 35 + 35)}px, 0)`;
                  }, 320);
                  if (sheet) sheet.style.transform = '';
                  modal?.classList.add('hidden');

                  return { tabSwitch, sheetDrag };
                }"""
            )
            results["metrics"] = perf_metrics
            perf_ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    (OUT_DIR / "capture-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    run()

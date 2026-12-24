import os
import struct
from playwright.sync_api import sync_playwright

svg_full = open('public/logo.svg', 'r', encoding='utf-8').read()
svg_fg = (
    svg_full
    .replace('<rect width="512" height="512" rx="112" fill="url(#sBg)"/>', '')
    .replace('viewBox="0 0 512 512"', 'viewBox="-110 -110 732 732"')
)
svg_splash = (
    svg_full
    .replace('rx="112" fill="url(#sBg)"', 'rx="0" fill="#090A10"')
    .replace('viewBox="0 0 512 512"', 'viewBox="-128 -128 768 768"')
)


def render_png(page, svg_text, w, h, out_path):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    page.set_viewport_size({'width': w, 'height': h})
    html = (
        f'<html><body style="margin:0;padding:0;background:transparent;'
        f'overflow:hidden;display:flex;align-items:center;justify-content:center;'
        f'width:{w}px;height:{h}px;">{svg_text}</body></html>'
    )
    page.set_content(html)
    page.evaluate(
        f'const s=document.querySelector("svg"); if(s){{s.setAttribute("width","{w}"); s.setAttribute("height","{h}");}}'
    )
    page.screenshot(path=out_path, omit_background=True)


def write_ico(png_paths, ico_path):
    entries = []
    for p in png_paths:
        data = open(p, 'rb').read()
        w, h = struct.unpack('>II', data[16:24])
        entries.append((w, h, data))
    header = struct.pack('<HHH', 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    dir_bytes = b''
    img_bytes = b''
    for w, h, data in entries:
        bw = 0 if w >= 256 else w
        bh = 0 if h >= 256 else h
        dir_bytes += struct.pack('<BBBBHHII', bw, bh, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
        img_bytes += data
    with open(ico_path, 'wb') as f:
        f.write(header + dir_bytes + img_bytes)


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(device_scale_factor=1)

    # 1. Web / PWA icons
    render_png(page, svg_full, 192, 192, 'public/icon-192.png')
    render_png(page, svg_full, 512, 512, 'public/icon-512.png')

    # 2. Laptop App (Electron) icons
    render_png(page, svg_full, 512, 512, 'host-app/icon.png')
    render_png(page, svg_full, 32, 32, 'host-app/tray-icon.png')
    ico_tmp = []
    for sz in [16, 32, 48, 64, 128, 256]:
        tp = f'host-app/_ico_{sz}.png'
        render_png(page, svg_full, sz, sz, tp)
        ico_tmp.append(tp)
    write_ico(ico_tmp, 'host-app/icon.ico')
    for tp in ico_tmp:
        os.remove(tp)

    # 3. Android Launcher Icons (all densities: launcher, round, adaptive foreground)
    densities = {
        'mdpi': (48, 108),
        'hdpi': (72, 162),
        'xhdpi': (96, 216),
        'xxhdpi': (144, 324),
        'xxxhdpi': (192, 432),
    }
    for d, (sz, fgsz) in densities.items():
        base = f'android/app/src/main/res/mipmap-{d}'
        render_png(page, svg_full, sz, sz, f'{base}/ic_launcher.png')
        render_png(page, svg_full, sz, sz, f'{base}/ic_launcher_round.png')
        render_png(page, svg_fg, fgsz, fgsz, f'{base}/ic_launcher_foreground.png')

    # 4. Android Splash Screen (matching dark obsidian #090A10 + centered vault door)
    render_png(page, svg_splash, 512, 512, 'android/app/src/main/res/drawable/splash.png')
    for folder in os.listdir('android/app/src/main/res'):
        if folder.startswith('drawable-port-') or folder.startswith('drawable-land-'):
            sp = os.path.join('android/app/src/main/res', folder, 'splash.png')
            if os.path.exists(sp):
                render_png(page, svg_splash, 512, 512, sp)

    browser.close()

print('GENERATED_ALL_SUBERN_ICONS_OK')

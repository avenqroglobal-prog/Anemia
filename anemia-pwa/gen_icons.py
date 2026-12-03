"""Generate app icons for AnemiaCheck (heart + drop mark on brand colours)."""
from PIL import Image, ImageDraw
import math
import os

OUT = os.path.join(os.path.dirname(__file__), "icons")
os.makedirs(OUT, exist_ok=True)

BG = (63, 125, 110, 255)      # deep teal
BG_DARK = (47, 97, 85, 255)
MARK = (247, 239, 228, 255)   # cream mark on teal bg
DROP = (192, 86, 74, 255)     # terracotta drop accent


def heart_path(cx, cy, scale):
    """Return a list of (x, y) points approximating a heart silhouette."""
    pts = []
    for i in range(0, 361, 4):
        t = math.radians(i)
        x = 16 * math.sin(t) ** 3
        y = -(13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t))
        pts.append((cx + x * scale, cy + y * scale))
    return pts


def make_icon(size, maskable=False, path=None):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    if maskable:
        # maskable icons must fill the full square (safe zone ~40% radius);
        # keep the mark within the inner 80% to survive OS masking.
        draw.rectangle([0, 0, size, size], fill=BG)
        content_scale = 0.62
    else:
        # rounded-square "app icon" look for non-maskable use
        radius = int(size * 0.22)
        draw.rounded_rectangle([0, 0, size, size], radius=radius, fill=BG)
        content_scale = 0.72

    cx, cy = size / 2, size / 2 * 1.04
    scale = (size * content_scale) / 34.0
    pts = heart_path(cx, cy, scale)
    draw.polygon(pts, fill=MARK)

    # small drop accent bottom-right of the heart for a distinct silhouette
    drop_r = size * 0.085
    dx, dy = cx + size * 0.20, cy + size * 0.10
    draw.ellipse([dx - drop_r, dy - drop_r, dx + drop_r, dy + drop_r], fill=DROP)

    img.save(path)
    print("wrote", path, size, "maskable" if maskable else "")


make_icon(192, False, os.path.join(OUT, "icon-192.png"))
make_icon(512, False, os.path.join(OUT, "icon-512.png"))
make_icon(192, True, os.path.join(OUT, "icon-maskable-192.png"))
make_icon(512, True, os.path.join(OUT, "icon-maskable-512.png"))

# Apple touch icon (no transparency, opaque bg expected)
apple = Image.new("RGB", (180, 180), BG[:3])
src = Image.open(os.path.join(OUT, "icon-192.png")).convert("RGBA").resize((180, 180))
apple.paste(src, (0, 0), src)
apple.save(os.path.join(OUT, "apple-touch-icon.png"))
print("wrote apple-touch-icon.png")

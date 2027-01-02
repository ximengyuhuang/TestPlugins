"""Generate the deterministic PageLab fixture images.

Run with the bundled Python + Pillow. The committed JPG/PNG files are the
source of truth for the Pages-hosted fixtures; this script is for regeneration.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent / "assets"
OUT.mkdir(parents=True, exist_ok=True)
BOLD = r"C:\Windows\Fonts\msyhbd.ttc"
REG = r"C:\Windows\Fonts\msyh.ttc"


def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size)


def grad(w, h, c1, c2):
    im = Image.new("RGB", (w, h), c1)
    px = im.load()
    for y in range(h):
        t = y / max(1, h - 1)
        for x in range(w):
            u = (x / max(1, w - 1) * 0.25 + t * 0.75)
            px[x, y] = tuple(int(c1[i] * (1 - u) + c2[i] * u) for i in range(3))
    return im


def center(draw, w, y, text, f, fill=(255, 255, 255)):
    box = draw.textbbox((0, 0), text, font=f)
    draw.text(((w - (box[2] - box[0])) / 2, y), text, font=f, fill=fill)


def cover(name, title, sub, c1, c2, w=1280, h=720):
    im = grad(w, h, c1, c2)
    d = ImageDraw.Draw(im, "RGBA")
    # a few large translucent discs give each fixture a clearly different look
    for i, r in enumerate((230, 150, 90)):
        x = int(w * 0.78) - i * 70
        y = int(h * 0.40) + i * 30
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, 18))
    d.rectangle((0, 0, 22, h), fill=(255, 255, 255, 150))
    # Keep the top-left and bottom corners free: the App overlays its type tag
    # (top-left), views count and duration (bottom corners) there.
    d.text((64, h * 0.21), "PageLab / fixture", font=font(28), fill=(255, 255, 255, 210))
    d.text((58, h * 0.30), title, font=font(104, True), fill=(255, 255, 255, 255))
    d.text((64, h * 0.56), sub, font=font(48), fill=(255, 255, 255, 240))
    im.save(OUT / name, quality=88)


cover("cover-video.jpg", "普通视频", "普通视频 · 单集", (12, 34, 68), (0, 130, 145))
cover("cover-series.jpg", "多集视频", "多集视频 · 3 集自动接续", (47, 22, 82), (170, 48, 120))
cover("cover-audio.jpg", "纯音频", "MP3 · 00:20 · 封面不裁切", (82, 39, 13), (188, 114, 40), 1200, 1200)
cover("cover-gallery.jpg", "图集", "6 张图片 · GalleryActivity", (16, 62, 42), (64, 138, 82))

for slug, label, c1, c2 in [
    ("alice", "A", (26, 94, 160), (72, 164, 196)),
    ("bob", "B", (120, 52, 122), (182, 100, 160)),
    ("carol", "C", (34, 110, 88), (110, 172, 110)),
]:
    im = grad(220, 220, c1, c2)
    d = ImageDraw.Draw(im)
    center(d, 220, 62, "作者 " + slug.title(), font(28, True))
    center(d, 220, 98, label, font(80, True))
    im.save(OUT / ("avatar-" + slug + ".png"))

colors = [
    ((37, 55, 92), (110, 142, 194)),
    ((92, 37, 55), (194, 110, 142)),
    ((37, 92, 55), (110, 194, 142)),
    ((92, 80, 37), (194, 176, 110)),
    ((55, 37, 92), (142, 110, 194)),
    ((37, 77, 92), (110, 176, 194)),
]
for i, (c1, c2) in enumerate(colors, 1):
    im = grad(720, 960, c1, c2)
    d = ImageDraw.Draw(im)
    d.rectangle((0, 0, 720, 960), outline=(255, 255, 255, 110), width=14)
    center(d, 720, 300, "图集", font(70, True))
    center(d, 720, 405, "%02d / 06" % i, font(132, True))
    center(d, 720, 590, "PageLab fixture", font(34))
    im.save(OUT / ("gallery-%02d.jpg" % i), quality=86)

# Simple mark for the site picker icon.
im = grad(256, 256, (40, 58, 140), (0, 150, 150))
d = ImageDraw.Draw(im)
d.rounded_rectangle((35, 35, 221, 221), radius=34, outline=(255, 255, 255), width=12)
center(d, 256, 76, "P", font(110, True))
center(d, 256, 190, "PageLab", font(24, True))
im.save(OUT / "icon.png")

print("wrote", len(list(OUT.iterdir())), "files to", OUT)

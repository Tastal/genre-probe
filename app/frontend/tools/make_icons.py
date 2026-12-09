"""用 brand/noxprism-logo.png（夜棱镜的标志，1254×1254）生成网站要用的图标。

原图的线很细、带光晕，缩到浏览器标签那么小（16、32 像素）就看不清了，
所以小尺寸用同一个构图重画的矢量版：线加粗、去掉光晕；大尺寸直接裁原图。

生成到 static/：
    mark.svg              页面标题旁的标志（矢量，透明底）
    favicon.svg           浏览器标签上的小图标（矢量，深色圆角底）
    favicon.ico           同上的 16/32/48 像素位图版，给不认 SVG 图标的浏览器
    apple-touch-icon.png  iPhone 添加到主屏幕时的图标（180×180，裁原图）
    wordmark.webp         网页左上角标题里的“夜棱镜”字样（棱镜图形用 mark.svg）
    brand/noxprism-app.ico 本地版桌面快捷方式的图标（16–256 像素）
    og-image.jpg          分享链接时的预览图（1200×630，竖排中英文标志）

用法（Windows 的 Python，需要 Pillow）：
    python tools/make_icons.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent.parent
BRAND = HERE.parent / "brand"          # app/brand
SRC = BRAND / "noxprism-logo.png"
LOCKUPS = BRAND / "lockups"   # 带名字的各种排法（透明底，英文名连写 NOXPRISM）
OUT = HERE / "static"

# 构图（原图坐标）：三棱镜正面是三角形，右边一个窄侧面；一束光从左边射入，在镜里弯一下，从右边射出
APEX, LEFT, RIGHT, BACK = (627, 383), (375, 823), (848, 823), (903, 770)
HIT_IN, HIT_OUT = (444, 703), (749, 625)        # 光束打在左、右两条边上的点
BEND = ((565, 765), (676, 727))                 # 镜里那段向下兜的弧线（三次贝塞尔的两个控制点，按原图描出来的）
SLOPE_IN, SLOPE_OUT = -0.1566, -0.1996          # 入射、出射光线的斜率

FG, BEAM_END, BG = "#EEF3FF", "#8EC5FF", "#070B18"


def ray_y(x: float, hit: tuple[int, int], slope: float) -> float:
    return hit[1] + slope * (x - hit[0])


def svg(view: tuple[int, int, int, int], edge: float, side: float, beam: float, bg: bool) -> str:
    x0, y0, w, h = view
    x1 = x0 + w
    yin, yout = ray_y(x0, HIT_IN, SLOPE_IN), ray_y(x1, HIT_OUT, SLOPE_OUT)
    tri = " ".join(f"{x},{y}" for x, y in (APEX, LEFT, RIGHT))
    back = rect = ""
    if bg:
        rect = f'  <rect x="{x0}" y="{y0}" width="{w}" height="{h}" rx="{w * 0.21:.0f}" fill="{BG}"/>\n'
    back = (f'  <polyline points="{APEX[0]},{APEX[1]} {BACK[0]},{BACK[1]} {RIGHT[0]},{RIGHT[1]}" fill="none" '
            f'stroke="{FG}" stroke-opacity=".55" stroke-width="{side}" stroke-linejoin="round"/>\n')
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x0} {y0} {w} {h}">\n'
        f'  <defs>\n'
        f'    <linearGradient id="beam" gradientUnits="userSpaceOnUse" x1="{x0}" y1="0" x2="{x1}" y2="0">\n'
        f'      <stop offset="0" stop-color="{FG}" stop-opacity="{0 if not bg else 0.9}"/>\n'
        f'      <stop offset=".25" stop-color="{FG}"/>\n'
        f'      <stop offset=".75" stop-color="{FG}"/>\n'
        f'      <stop offset="1" stop-color="{BEAM_END}"/>\n'
        f'    </linearGradient>\n'
        f'  </defs>\n'
        f'{rect}{back}'
        f'  <polygon points="{tri}" fill="none" stroke="{FG}" stroke-width="{edge}"/>\n'
        f'  <path d="M{x0},{yin:.1f} L{HIT_IN[0]},{HIT_IN[1]} C{BEND[0][0]},{BEND[0][1]} {BEND[1][0]},{BEND[1][1]} '
        f'{HIT_OUT[0]},{HIT_OUT[1]} L{x1},{yout:.1f}" fill="none" stroke="url(#beam)" stroke-width="{beam}" '
        f'stroke-linecap="round"/>\n'
        f'</svg>\n'
    )


def bezier(p0, c1, c2, p1, n=40):
    pts = []
    for i in range(n + 1):
        t = i / n
        a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
        pts.append((a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0], a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1]))
    return pts


def favicon_bitmap(view: tuple[int, int, int, int], edge: float, side: float, beam: float, size: int) -> Image.Image:
    """和 favicon.svg 同样的图，用 Pillow 画（先画大图再缩小，边缘才平滑）。"""
    x0, y0, w, _ = view
    big = 1024
    k = big / w
    P = lambda p: ((p[0] - x0) * k, (p[1] - y0) * k)
    im = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, big - 1, big - 1), radius=w * 0.21 * k, fill=BG)
    d.line([P(APEX), P(BACK), P(RIGHT)], fill=(238, 243, 255, 140), width=round(side * k), joint="curve")
    beam_pts = [P((x0, ray_y(x0, HIT_IN, SLOPE_IN))), *map(P, bezier(HIT_IN, *BEND, HIT_OUT)),
                P((x0 + w, ray_y(x0 + w, HIT_OUT, SLOPE_OUT)))]
    d.line(beam_pts, fill=(200, 224, 255, 255), width=round(beam * k), joint="curve")
    d.line([P(APEX), P(LEFT), P(RIGHT), P(APEX), P(LEFT)], fill=FG, width=round(edge * k), joint="curve")
    return im.resize((size, size), Image.LANCZOS)


def main() -> None:
    mark_view = (340, 365, 600, 480)
    fav_view = (345, 318, 570, 570)
    (OUT / "mark.svg").write_text(svg(mark_view, edge=20, side=12, beam=12, bg=False), encoding="utf-8")
    (OUT / "favicon.svg").write_text(svg(fav_view, edge=42, side=26, beam=30, bg=True), encoding="utf-8")
    icons = [favicon_bitmap(fav_view, 42, 26, 30, s) for s in (48, 32, 16)]
    icons[0].save(OUT / "favicon.ico", sizes=[(48, 48), (32, 32), (16, 16)], append_images=icons[1:])
    # 本地版桌面快捷方式的图标：大尺寸用细一点的线，48 及以下和网页小图标一样粗
    app = [favicon_bitmap(fav_view, 28, 18, 20, s) for s in (256, 128, 64)] + [favicon_bitmap(fav_view, 42, 26, 30, s) for s in (48, 32, 24, 16)]
    app[0].save(BRAND / "noxprism-app.ico", sizes=[im.size for im in app], append_images=app[1:])

    logo = Image.open(SRC).convert("RGB")
    logo.crop((290, 253, 990, 953)).resize((180, 180), Image.LANCZOS).save(OUT / "apple-touch-icon.png", optimize=True)

    # 网页标题（方案 C）：棱镜用 mark.svg，名字用这张“夜棱镜”字样图，两者在页面上一样高。
    # 字样从横排标志（棱镜 + 夜棱镜）里切出来：按透明的空隙切掉棱镜；字在大屏上最高约 40 像素，存 160 高，视网膜屏也清楚。
    # 改了高度要同步改 static/index.html 里 wordmark.webp 的 width、height
    title = Image.open(LOCKUPS / "noxprism-horizontal-zh.png").convert("RGBA")
    title = title.crop(title.getchannel("A").getbbox())
    alpha = title.getchannel("A").point(lambda v: 255 if v > 40 else 0)
    cols = [alpha.crop((x, 0, x + 1, title.height)).getbbox() is not None for x in range(title.width)]
    gaps, start = [], None
    for x, on in enumerate(cols):
        if not on and start is None:
            start = x
        if on and start is not None:
            gaps.append((x - start, start, x))
            start = None
    _, _, split = max(gaps)  # 棱镜光束尖端和“夜”字之间是最宽的一段空隙
    word = title.crop((split, 0, title.width, title.height))
    word = word.crop(word.getchannel("A").getbbox())
    word.resize((round(word.width * 160 / word.height), 160), Image.LANCZOS).save(OUT / "wordmark.webp", quality=90, method=6)

    # 分享预览图：竖排的中英文标志，放在深色底的正中
    og = Image.new("RGBA", (1200, 630), BG)
    lock = Image.open(LOCKUPS / "noxprism-vertical-bilingual.png").convert("RGBA")
    lock = lock.crop(lock.getchannel("A").getbbox())
    lock = lock.resize((round(lock.width * 470 / lock.height), 470), Image.LANCZOS)
    og.alpha_composite(lock, ((1200 - lock.width) // 2, (630 - lock.height) // 2))
    og.convert("RGB").save(OUT / "og-image.jpg", quality=85, optimize=True)
    for f in ("mark.svg", "favicon.svg", "favicon.ico", "apple-touch-icon.png", "wordmark.webp", "og-image.jpg"):
        print(f"static/{f}  {(OUT / f).stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()

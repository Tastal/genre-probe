"""把网页版打包到 dist/：一个纯静态网站，放到任何静态托管（EdgeOne Pages、Cloudflare Pages 等）就能用。

用法（Windows 或 WSL 的 Python 都行，不需要额外安装东西）：
    python tools/build_web.py

网页版和本地版共用 static/ 里的页面和脚本，区别是：
- 分析在访客的浏览器里做（web/analyzer.js 解码，web/analyzer-worker.js 算曲风、web/rhythm-worker.js 算 BPM 和调性，
  两个线程同时跑），歌不上传
- 分轨按钮点了弹出“分轨即将上线”的提示框，并记一次点击（填了百度统计 ID 才会发出去）
- 字体改成自带的（国内打不开 Google Fonts）
设置在 web/site.json：名称（title、title_en、浏览器标签上的 page_title）、简介、网址（site_url，填了才生成分享预览信息）、
外观（skin a / c，C 的画面 cstyle）、是否保留“设计方案”切换、百度统计 ID、源代码地址。
标志和图标先用 tools/make_icons.py 生成到 static/。
模型文件先用 tools/make_web_model.py 生成到 web/models/。
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
STATIC = HERE / "static"
WEB = HERE / "web"
DIST = HERE / "dist"
MARK = ".genre-probe-dist"   # dist 里有这个文件才会被整个清掉，防止删错目录

STATIC_FILES = ["base.css", "skin-a.css", "skin-c.css", "stage-a.js", "stage-c2d.js", "stage-c.js",
                "stage-tracks.js", "app.js",
                # 标志和图标（tools/make_icons.py 从 brand/noxprism-logo.png 生成）
                "mark.svg", "favicon.svg", "favicon.ico", "apple-touch-icon.png", "wordmark.webp", "og-image.jpg"]
WEB_FILES = ["analyzer.js", "analyzer-worker.js", "rhythm-worker.js", "site.js"]
MODEL_FILES = ["discogs-effnet.onnx", "discogs400-labels.json", "house_sub_head.json", "musicnn-mel.json"]

# 不需要跨源隔离（COOP/COEP）：两个分析线程各自单线程运行，用不到 SharedArrayBuffer，
# 不发这两个头，也就不会挡住百度统计这类第三方脚本
HEADERS = {
    "X-Content-Type-Options": "nosniff",
}
THEME_COLOR = {"c": "#070B18"}   # 和方案 C 的底色一样
# 结构化数据里列的功能（给搜索引擎和 AI 搜索看）。改了识别范围记得改这里和 web/llms.txt
FEATURES = [
    "识别电子音乐曲风：House、Techno、Trance、Dubstep / Trap、Drum & Bass、Hardstyle、UK Garage、Disco、氛围等大类",
    "House 细分风格：Deep House、Tech House、Progressive House、Future House、Bass House 等",
    "检测 BPM 和调性",
    "在浏览器里分析，音频不上传",
]
ASSET_CACHE = "public, max-age=604800"   # 脚本、模型带 ?v= 版本号，换版本会重新下载
PAGE_CACHE = "no-cache"


def fail(msg: str) -> None:
    sys.exit(f"打包失败：{msg}")


def site_url(cfg: dict) -> str:
    """web/site.json 里的网址，去掉末尾的 /；没填就是空字符串。"""
    url = (cfg.get("site_url") or "").strip().rstrip("/")
    if url and not re.fullmatch(r"https://[\w.-]+", url):
        fail('web/site.json 里 site_url 应该是 "https://域名" 的样子，后面不带路径')
    return url


def site_name(cfg: dict) -> str:
    return f'{cfg["title"]} {cfg["title_en"]}' if cfg.get("title_en") else cfg["title"]


def json_ld(cfg: dict, url: str) -> str:
    """告诉搜索引擎和 AI 搜索：这是一个免费的在线工具，能做什么。"""
    data = {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": cfg["title"],
        "alternateName": cfg.get("title_en") or None,
        "url": f"{url}/",
        "description": cfg["description"],
        "image": f"{url}/static/og-image.jpg",
        "inLanguage": "zh-CN",
        "applicationCategory": "MultimediaApplication",
        "operatingSystem": "任何带现代浏览器的设备",
        "browserRequirements": "需要 JavaScript 和 WebAssembly",
        "isAccessibleForFree": True,
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
        "featureList": FEATURES,
    }
    src = (cfg.get("source_url") or "").strip()
    if src:
        data["sameAs"] = [src]
    data = {k: val for k, val in data.items() if val is not None}
    # 放在 <script> 里，< 要转义，免得内容里出现 </script> 提前结束标签
    return json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")


def must_sub(pattern: str, repl: str, text: str, what: str, flags: int = 0, count: int = 0) -> str:
    new, n = re.subn(pattern, repl, text, count=count, flags=flags)
    if n == 0:
        fail(f"static/index.html 里找不到{what}，页面结构变了，请更新 tools/build_web.py")
    return new


def copy(src: Path, dst: Path) -> None:
    if not src.is_file():
        fail(f"缺少文件 {src.relative_to(HERE)}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)


def build_index(cfg: dict, v: str) -> str:
    s = (STATIC / "index.html").read_text(encoding="utf-8")
    attrs = f'lang="zh-CN" data-mode="web" data-cstyle="{html.escape(cfg["cstyle"])}"'
    s = must_sub(r'<html lang="zh-CN">', f"<html {attrs}>", s, "<html> 标签")
    page_title = cfg.get("page_title") or cfg["title"]
    skin = cfg["skin"]
    if skin not in ("a", "c"):
        fail('web/site.json 里 skin 只能是 "a" 或 "c"')
    head = (f'<title>{html.escape(page_title)}</title>\n'
            f'<meta name="description" content="{html.escape(cfg["description"])}">')
    if skin in THEME_COLOR:   # 手机浏览器的地址栏、状态栏跟页面同色
        head += f'\n<meta name="theme-color" content="{THEME_COLOR[skin]}">'
    # 分享链接时的标题、简介和预览图，以及给搜索引擎看的结构化数据。都要写完整网址，所以填了网址（site_url）才加
    url = site_url(cfg)
    if url:
        e = html.escape
        head += (f'\n<link rel="canonical" href="{e(url)}/">\n'
                 f'<meta property="og:type" content="website">\n'
                 f'<meta property="og:site_name" content="{e(site_name(cfg))}">\n'
                 f'<meta property="og:locale" content="zh_CN">\n'
                 f'<meta property="og:url" content="{e(url)}/">\n'
                 f'<meta property="og:title" content="{e(page_title)}">\n'
                 f'<meta property="og:description" content="{e(cfg["description"])}">\n'
                 f'<meta property="og:image" content="{e(url)}/static/og-image.jpg">\n'
                 f'<meta property="og:image:width" content="1200">\n'
                 f'<meta property="og:image:height" content="630">\n'
                 f'<meta name="twitter:card" content="summary_large_image">\n'
                 f'<script type="application/ld+json">{json_ld(cfg, url)}</script>')
    s = must_sub(r"<title>.*?</title>", lambda m: head, s, "<title>")

    if cfg.get("keep_switch"):
        init = (f'try {{ document.documentElement.dataset.skin = localStorage.getItem("gpSkin") || "{skin}"; }}\n'
                f'  catch {{ document.documentElement.dataset.skin = "{skin}"; }}')
    else:
        init = f'document.documentElement.dataset.skin = "{skin}";'
    s = must_sub(r"(<script>\s*// 在首次绘制前定下设计方案，避免闪一下\s*)try \{.*?\}\s*catch \{.*?\}",
                 lambda m: m.group(1) + init, s, "设计方案初始化脚本", flags=re.S)

    # 国内打不开 Google Fonts：换成自带的西文字体，中文用系统字体
    s = must_sub(r'<link rel="preconnect" href="https://fonts\.googleapis\.com">\s*'
                 r'<link rel="preconnect" href="https://fonts\.gstatic\.com" crossorigin>\s*'
                 r"<!--.*?-->\s*<link rel=\"stylesheet\" media=\"print\"[^>]*fonts\.googleapis\.com[^>]*>",
                 f'<link rel="stylesheet" href="static/fonts/fonts.css?v={v}">', s, "Google Fonts 链接", flags=re.S)
    s = must_sub(r'(href|src)="/static/([\w.-]+)"', lambda m: f'{m.group(1)}="static/{m.group(2)}?v={v}"', s,
                 "/static/ 引用")
    s = must_sub(r'(<script src="static/app\.js\?v=\w+"></script>)',
                 f'<script src="web/site.js?v={v}"></script>\n<script src="web/analyzer.js?v={v}"></script>\n'
                 r"\1", s, "app.js 的 <script>")

    if not cfg.get("keep_switch"):
        s = must_sub(r'<fieldset class="switch( variant)?">.*?</fieldset>\s*', "", s, "设计方案切换", flags=re.S)

    s = must_sub(r'<footer class="notes">\s*<p>.*?</p>\s*</footer>',
                 '<footer class="notes">\n    <p>歌只在你的浏览器里分析，不会上传。</p>\n'
                 '    <p><a href="about.html">模型与开源许可</a></p>\n  </footer>', s, "页脚", flags=re.S)

    tongji = (cfg.get("baidu_tongji") or "").strip()
    if tongji:
        if not re.fullmatch(r"[0-9a-f]{32}", tongji):
            fail("web/site.json 里 baidu_tongji 应该是 32 位的统计 ID（hm.js? 后面那串）")
        snippet = ('<script>\n  var _hmt = _hmt || [];\n  (function () {\n'
                   '    var hm = document.createElement("script");\n'
                   f'    hm.src = "https://hm.baidu.com/hm.js?{tongji}";\n'
                   '    var s = document.getElementsByTagName("script")[0];\n'
                   '    s.parentNode.insertBefore(hm, s);\n  })();\n</script>\n</head>')
        s = must_sub(r"</head>", snippet, s, "</head>", count=1)
    return s


def build_about(cfg: dict) -> str:
    s = (WEB / "about.html").read_text(encoding="utf-8")
    src = (cfg.get("source_url") or "").strip()
    source = (f'\n  <h2>本站源代码</h2>\n  <p><a href="{html.escape(src)}">{html.escape(src)}</a></p>\n'
              if src else "")
    desc = f'{cfg["title"]}用到的曲风识别模型、开源软件和各自的许可。'
    head = f'<meta name="description" content="{html.escape(desc)}">'
    if THEME_COLOR.get(cfg["skin"]):
        head += f'\n<meta name="theme-color" content="{THEME_COLOR[cfg["skin"]]}">'
    url = site_url(cfg)
    if url:
        head += f'\n<link rel="canonical" href="{html.escape(url)}/about.html">'
    return (s.replace("{{TITLE}}", html.escape(cfg["title"])).replace("{{HEAD}}", head)
            .replace("{{SOURCE}}", source))


def seo_files(cfg: dict, dist: Path) -> None:
    """找不到页面时的 404 页；填了网址的话，再加搜索引擎和 AI 爬虫要读的 robots.txt、sitemap.xml、llms.txt。"""
    url = site_url(cfg)
    fill = lambda s: (s.replace("{{TITLE}}", html.escape(cfg["title"]))
                      .replace("{{TITLE_EN}}", html.escape(cfg.get("title_en") or ""))
                      .replace("{{URL}}", url or "")
                      .replace("{{SOURCE_URL}}", (cfg.get("source_url") or "").strip()))
    (dist / "404.html").write_text(fill((WEB / "404.html").read_text(encoding="utf-8")), encoding="utf-8")
    if not url:
        return
    (dist / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {url}/sitemap.xml\n", encoding="utf-8")
    today = time.strftime("%Y-%m-%d")
    pages = [("/", "1.0"), ("/about.html", "0.3")]
    urls = "".join(f"  <url><loc>{url}{p}</loc><lastmod>{today}</lastmod><priority>{pr}</priority></url>\n"
                   for p, pr in pages)
    (dist / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n'
                                      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                      f"{urls}</urlset>\n", encoding="utf-8")
    (dist / "llms.txt").write_text(fill((WEB / "llms.txt").read_text(encoding="utf-8")), encoding="utf-8")


def headers_files(dist: Path) -> None:
    # Cloudflare Pages / Netlify 的写法
    lines = ["/*"] + [f"  {k}: {val}" for k, val in HEADERS.items()]
    lines += ["", "/static/*", f"  Cache-Control: {ASSET_CACHE}", "", "/web/*", f"  Cache-Control: {ASSET_CACHE}",
              "", "/", f"  Cache-Control: {PAGE_CACHE}", "", "/index.html", f"  Cache-Control: {PAGE_CACHE}", ""]
    (dist / "_headers").write_text("\n".join(lines), encoding="utf-8")
    # EdgeOne Pages 的写法（edgeone.json）
    hdr = lambda d: [{"key": k, "value": val} for k, val in d.items()]
    conf = {"headers": [
        {"source": "/*", "headers": hdr(HEADERS)},
        {"source": "/static/*", "headers": hdr({"Cache-Control": ASSET_CACHE})},
        {"source": "/web/*", "headers": hdr({"Cache-Control": ASSET_CACHE})},
        {"source": "/", "headers": hdr({"Cache-Control": PAGE_CACHE})},
        {"source": "/index.html", "headers": hdr({"Cache-Control": PAGE_CACHE})},
    ]}
    (dist / "edgeone.json").write_text(json.dumps(conf, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    cfg = json.loads((WEB / "site.json").read_text(encoding="utf-8"))
    if DIST.exists():
        if not (DIST / MARK).is_file():
            fail(f"{DIST} 已存在但不是打包生成的目录，不敢删，请先自己移走")
        shutil.rmtree(DIST)
    DIST.mkdir()
    (DIST / MARK).write_text("由 tools/build_web.py 生成，重新打包时整个目录会被清空。\n", encoding="utf-8")

    for f in STATIC_FILES:
        copy(STATIC / f, DIST / "static" / f)
    copy(STATIC / "favicon.ico", DIST / "favicon.ico")   # 有的浏览器不看页面里写的图标，直接要网站根目录的这个文件
    for f in (WEB / "fonts").iterdir():
        copy(f, DIST / "static" / "fonts" / f.name)
    for f in WEB_FILES:
        copy(WEB / f, DIST / "web" / f)
    for f in MODEL_FILES:
        copy(WEB / "models" / f, DIST / "web" / "models" / f)
    for f in (WEB / "vendor").rglob("*"):
        if f.is_file():
            copy(f, DIST / "web" / "vendor" / f.relative_to(WEB / "vendor"))

    # 版本号：所有文件内容的哈希。内容一变，页面引用的网址就变，访客的浏览器会重新下载
    h = hashlib.sha256()
    for f in sorted(p for p in DIST.rglob("*") if p.is_file()):
        h.update(str(f.relative_to(DIST)).encode())
        h.update(f.read_bytes())
    v = h.hexdigest()[:10]

    (DIST / "index.html").write_text(build_index(cfg, v), encoding="utf-8")
    (DIST / "about.html").write_text(build_about(cfg), encoding="utf-8")
    seo_files(cfg, DIST)
    headers_files(DIST)

    total = sum(p.stat().st_size for p in DIST.rglob("*") if p.is_file())
    first = sum((DIST / "web" / p).stat().st_size for p in
                ["models/discogs-effnet.onnx", "vendor/ort/ort-wasm-simd-threaded.wasm",
                 "vendor/essentia/essentia-wasm.web.wasm"])
    print(f"已打包到 {DIST}（版本 {v}，共 {total / 1e6:.1f} MB；第一次分析要下载约 {first / 1e6:.0f} MB 模型）")
    print(f"外观：方案 {cfg['skin'].upper()}" + ("，保留切换开关" if cfg.get("keep_switch") else ""))
    if not (cfg.get("baidu_tongji") or "").strip():
        print("提醒：还没填百度统计 ID（web/site.json 的 baidu_tongji），分轨按钮的点击不会被统计")
    if not (cfg.get("source_url") or "").strip():
        print("提醒：还没填源代码地址（web/site.json 的 source_url）。用了 AGPL 的 essentia.js，上线后要公开网页源代码")


if __name__ == "__main__":
    main()

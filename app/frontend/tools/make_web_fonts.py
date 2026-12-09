"""生成网页版自带的中文字体：Noto Serif SC 里只留页面上用到的字（约几十 KB）。

国内很多 Windows 10 电脑没有 Noto Serif SC，只能退回宋体，小字发虚、粗体是假粗体。
自带一份只含界面文字的子集，各平台看到的标题、按钮、标签就都一样了。
歌名这类事先不知道的文字不用这份字体（见 skin-c.css 的 --font-free），免得一行里两种字体混排。

用法（需要 fonttools 和 brotli：python -m pip install fonttools brotli）：
    python tools/make_web_fonts.py [Noto Serif SC 可变字体的路径]
不给路径时用 Windows 自带的 C:/Windows/Fonts/NotoSerifSC-VF.ttf。
改了页面上的中文（static/index.html、static/app.js、web/*.js、web/site.json、tools/build_web.py 生成的页脚）后重新运行一次；
漏掉的字会自动退回系统字体，不会显示成方框。字体许可：SIL Open Font License 1.1。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE / "tools"))
import build_web  # noqa: E402  用它拼出网页版最终的 index.html，页脚等打包时加的文字也就都在里面

OUT = HERE / "web" / "fonts" / "noto-serif-sc-ui.woff2"
DEFAULT_SRC = Path("C:/Windows/Fonts/NotoSerifSC-VF.ttf")
CJK = re.compile(r"[\u3000-\u303f\u3400-\u9fff\uff00-\uffef\u2014\u2018\u2019\u201c\u201d\u2026\u00b7]")


def strip_js_comments(s: str) -> str:
    s = re.sub(r"/\*.*?\*/", "", s, flags=re.S)
    return re.sub(r"(?m)(^|[^:\\])//.*$", r"\1", s)


def ui_text() -> str:
    cfg = json.loads((HERE / "web" / "site.json").read_text(encoding="utf-8"))
    page = build_web.build_index(cfg, "0")
    page = re.sub(r"<!--.*?-->", "", page, flags=re.S)
    parts = [strip_js_comments(page), cfg["title"], cfg["description"]]
    for f in [HERE / "static" / "app.js", *sorted((HERE / "web").glob("*.js"))]:
        parts.append(strip_js_comments(f.read_text(encoding="utf-8")))
    return "".join(parts)


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    if not src.is_file():
        sys.exit(f"找不到字体文件 {src}。从 https://github.com/notofonts/noto-cjk 下载 Noto Serif SC 可变字体后把路径传进来")
    # 另外带上全部英文字母、数字和符号：界面里的数字、文件格式名也用同一套字体，不会退回宋体的西文
    chars = sorted(set(CJK.findall(ui_text())) | {chr(c) for c in range(0x20, 0x7F)})
    font = TTFont(src, lazy=False)
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    s = subset.Subsetter(opts)
    s.populate(text="".join(chars))
    s.subset(font)
    # 页面只用到常规（400）和粗体（700），把字重轴收窄到这一段，文件小一些
    font = instancer.instantiateVariableFont(font, {"wght": (400, 700)})
    font.flavor = "woff2"
    font.save(OUT)
    print(f"已生成 {OUT.relative_to(HERE)}：{len(chars)} 个字，{OUT.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()

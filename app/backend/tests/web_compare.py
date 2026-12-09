"""对比网页版（浏览器里分析）和本地版（analyze.py）的结果。

    python tests/web_compare.py 本地结果.json 网页结果.json

本地结果由 tests/web_reference.py 生成；网页结果是测试页 POST 到 tools/serve_web.py --results 的文件。
看页面上实际显示的东西：大字结论（大类 + 明确/偏向/混合）、曲风前 3、细分风格前 3、BPM、调性，以及分数差多少。
"""
from __future__ import annotations

import json
import sys


def shown_fine(r: dict) -> list[str]:
    # 和页面 renderResult 一样：House 用子风格，其他用 Discogs 风格（去掉和大类同名的）
    if r.get("house_sub"):
        return [x["name"] for x in r["house_sub"]["items"]]
    main = (r.get("verdict") or {}).get("group", "").split("（")[0].strip()
    return [s["name"] for s in r["styles"] if s["name"] != main][:3]


def main() -> None:
    ref = json.load(open(sys.argv[1], encoding="utf-8"))
    web = json.load(open(sys.argv[2], encoding="utf-8"))
    names = [n for n in ref if n in web]
    agree = {"结论": 0, "曲风前3": 0, "细分前3": 0, "细分第1": 0, "BPM": 0, "调性": 0}
    worst_share = worst_style = 0.0
    beat_offsets = []
    for n in names:
        a, b = ref[n], web[n]
        if "error" in a or "error" in b:
            print(f"{n}: 本地 {a.get('error', 'OK')} / 网页 {b.get('error', 'OK')}")
            continue
        va, vb = a["verdict"], b["verdict"]
        same_v = va == vb
        ga = [g["id"] for g in a["groups"][:3]]
        gb = [g["id"] for g in b["groups"][:3]]
        fa, fb = shown_fine(a), shown_fine(b)
        sa = {g["id"]: g["share"] for g in a["groups"]}
        sb = {g["id"]: g["share"] for g in b["groups"]}
        dshare = max(abs(sa.get(k, 0) - sb.get(k, 0)) for k in set(sa) | set(sb))
        st_a = {s["name"]: s["score"] for s in a["styles"]}
        st_b = {s["name"]: s["score"] for s in b["styles"]}
        dstyle = max(abs(st_a[k] - st_b[k]) for k in set(st_a) & set(st_b)) if set(st_a) & set(st_b) else 1
        bpm_ok = abs(a["bpm"]["value"] - b["bpm"]["value"]) <= 0.5
        key_ok = (a["key"]["key"], a["key"]["scale"]) == (b["key"]["key"], b["key"]["scale"])
        agree["结论"] += same_v
        agree["曲风前3"] += ga == gb
        agree["细分前3"] += fa == fb
        agree["细分第1"] += fa[:1] == fb[:1]
        agree["BPM"] += bpm_ok
        agree["调性"] += key_ok
        worst_share = max(worst_share, dshare)
        worst_style = max(worst_style, dstyle)
        # 节拍：网页版每个节拍离本地最近的节拍差多少
        ba, bb = a.get("beats") or [], b.get("beats") or []
        if ba and bb:
            j = 0
            for t in bb:
                while j + 1 < len(ba) and abs(ba[j + 1] - t) <= abs(ba[j] - t):
                    j += 1
                beat_offsets.append(abs(ba[j] - t))
        flags = "".join(["" if same_v else " 结论不同", "" if ga == gb else " 曲风顺序不同",
                         "" if fa == fb else " 细分不同", "" if bpm_ok else " BPM不同", "" if key_ok else " 调性不同"])
        print(f"{n[:48]:<48} {vb['level']}{vb['group'].split('（')[0]:<14} 大类最大差 {dshare:.3f} 风格最大差 {dstyle:.3f}"
              f"  BPM {a['bpm']['value']}/{b['bpm']['value']}  调 {a['key']['key']}{a['key']['scale'][:3]}/"
              f"{b['key']['key']}{b['key']['scale'][:3]}  用时 {b.get('elapsed_sec', '?')}s{flags}")
        if fa != fb:
            print(f"    细分 本地 {fa}  网页 {fb}")
    k = len(names)
    print("\n一致的歌：" + "，".join(f"{key} {v}/{k}" for key, v in agree.items()))
    print(f"大类占比最大差 {worst_share:.4f}，风格分数最大差 {worst_style:.4f}")
    if beat_offsets:
        beat_offsets.sort()
        p = lambda q: beat_offsets[min(len(beat_offsets) - 1, int(q * len(beat_offsets)))]
        print(f"节拍位置差：中位数 {p(0.5) * 1000:.0f} ms，95% {p(0.95) * 1000:.0f} ms，最大 {beat_offsets[-1] * 1000:.0f} ms")


if __name__ == "__main__":
    main()

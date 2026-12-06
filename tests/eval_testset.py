"""用测试集检验现在的识别结果。在 WSL 里运行：
   ~/.venvs/genre-probe/bin/python tests/eval_testset.py "/mnt/d/Tag Music Player/testset/beatport"
目录里要有 tracks.csv 和 audio/（由 testset/build_beatport.py 生成）。
--limit=120 只用 tracks.csv 的前 120 行，--report-only 不重跑、只重新统计。
每首歌的原始结果存到 results.json（已经跑过的不重跑），最后打印统计并写 report.csv。
改了 analyze.py 之后要加 --fresh 全部重跑，否则读到的还是旧结果。"""
import csv, json, re, sys, collections
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

# 厂牌标的曲风 → 我们的大类里哪些算对。None = 现在的大类里没有对应的位置
EXPECT = {
    **{g: {"house"} for g in ["Future House", "House", "Bass House", "Progressive House", "Melodic House", "Electro House",
                              "Tech House", "Deep House", "Future Bounce", "Tropical House", "Big Room House", "Slap House",
                              "Future Rave", "UK House", "Complextro"]},
    **{g: {"bass"} for g in ["Melodic Dubstep", "Future Bass", "Dubstep", "Trap", "Midtempo Bass", "Color Bass", "Riddim",
                             "Future Trap", "Bass Music"]},
    "Drumstep": {"bass", "dnb"}, "Glitch Hop": {"bass", "dnb"},
    **{g: {"dnb"} for g in ["Drum & Bass", "Neurofunk", "Liquid", "Breakbeat"]},
    "Hardstyle": {"hard"}, "Hardcore": {"hard"},
    "Garage": {"ukg"}, "Speed Garage": {"ukg"},
    "Trance": {"trance"}, "Techno": {"techno"},
    "Phonk": None, "Brazilian Phonk": None, "Hyperpop": None, "Jersey Club": None,
    # Beatport 商店的曲风名（Beatport EDM Key Dataset）
    "Minimal / Deep Tech": {"techno", "house"}, "Psy-Trance": {"trance"}, "Hard Dance": {"hard"}, "Breaks": {"dnb"},
    "Electronica / Downtempo": {"chill", "synth", "other"}, "Funky / Groove / Jackin' House": {"house"},
    "Big Room": {"house"}, "Hip-Hop / R&B": None,  # 非电子乐，当对照组
}
KEY_OK = re.compile(r"^[A-G][#b]? (major|minor)$")
PC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8,
      "A": 9, "A#": 10, "Bb": 10, "B": 11}


def load_rows(root: Path) -> list[dict]:
    rows = list(csv.DictReader(open(root / "tracks.csv", encoding="utf-8-sig")))
    lim = next((int(a.split("=")[1]) for a in sys.argv if a.startswith("--limit=")), None)
    return rows[:lim] if lim else rows


def run(root: Path) -> dict:
    from analyze import analyze
    rows = load_rows(root)
    res_path = root / "results.json"
    res = json.loads(res_path.read_text(encoding="utf-8")) if res_path.exists() and "--fresh" not in sys.argv else {}
    for i, r in enumerate(rows, 1):
        f = root / "audio" / r["file"]
        if r["file"] in res or not f.exists():
            continue
        try:
            a = analyze(str(f))
            a.pop("_beats", None)
            res[r["file"]] = a
        except Exception as e:  # noqa: BLE001
            res[r["file"]] = {"error": str(e)}
        print(f"[{i}/{len(rows)}] {r['file']}", flush=True)
        res_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    return res


def report(root: Path, res: dict) -> None:
    rows = load_rows(root)
    out, by_genre = [], collections.defaultdict(list)
    g_ok = g_n = bpm_ok = bpm_oct = bpm_n = key_ok = key_rel = key_n = 0
    for r in rows:
        a = res.get(r["file"])
        if not a or "error" in a:
            continue
        top = a["groups"][0] if a["groups"] else {"id": "-", "name": "-", "share": 0}
        exp = EXPECT.get(r["genre"])
        ok = None if exp is None else top["id"] in exp
        if ok is not None:
            g_n += 1; g_ok += ok
        t, e = float(r["bpm"] or 0), a["bpm"]["value"]
        b = ""
        if t:
            bpm_n += 1
            if abs(e - t) / t <= 0.03: b = "对"; bpm_ok += 1
            elif min(abs(e * 2 - t), abs(e / 2 - t)) / t <= 0.03: b = "差一倍"; bpm_oct += 1
            else: b = "错"
        k = ""
        if KEY_OK.match(r["key"] or ""):
            tk, ts = r["key"].split(); key_n += 1
            ek, es = a["key"]["key"], a["key"]["scale"]
            if PC[tk] == PC[ek] and ts == es: k = "对"; key_ok += 1
            elif ts != es and (PC[ek] - PC[tk]) % 12 == (3 if ts == "minor" else 9): k = "关系大小调"; key_rel += 1
            else: k = "错"
        styles = " / ".join(f'{s["name"]} {s["score"]:.2f}' for s in a["styles"][:3])
        row = {"曲风(厂牌)": r["genre"], "歌曲": f'{r["artist"]} - {r["title"]}', "判为大类": top["name"],
               "占比": f'{top["share"]:.0%}', "大类对不对": {True: "对", False: "错", None: "无对应大类"}[ok],
               "电子乐占比": f'{a["electronic_share"]:.0%}', "细分风格前三": styles,
               "BPM(厂牌)": r["bpm"], "BPM(识别)": e, "BPM": b, "调(厂牌)": r["key"],
               "调(识别)": f'{a["key"]["key"]} {a["key"]["scale"]}', "调对不对": k}
        out.append(row)
        by_genre[r["genre"]].append((ok, top["name"], a["styles"][0]["name"] if a["styles"] else "-", a["electronic_share"]))
    with open(root / "report.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(out[0])); w.writeheader(); w.writerows(out)
    print(f"\n歌曲数 {len(out)}")
    print(f"大类判断：{g_ok}/{g_n} = {g_ok / max(1, g_n):.0%}（另有 {len(out) - g_n} 首的曲风在现有大类里没有位置）")
    print(f"BPM：对 {bpm_ok}/{bpm_n} = {bpm_ok / max(1, bpm_n):.0%}，差一倍 {bpm_oct}，其余错")
    print(f"调：对 {key_ok}/{key_n} = {key_ok / max(1, key_n):.0%}，判成关系大小调 {key_rel}")
    print("\n按曲风：")
    count = lambda xs: ", ".join(f"{k}×{n}" for k, n in collections.Counter(xs).most_common(5))
    for g, v in sorted(by_genre.items()):
        n_ok = sum(1 for x in v if x[0])
        tag = "无对应" if v[0][0] is None else f"{n_ok}/{len(v)}"
        el = sum(x[3] for x in v) / len(v)
        print(f"  {g:26s} {tag:7s} 电子乐占比均值 {el:.0%} | 大类→ {count(x[1] for x in v)} | 第一细分→ {count(x[2] for x in v)}")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    res = json.loads((root / "results.json").read_text(encoding="utf-8")) if "--report-only" in sys.argv else run(root)
    report(root, res)

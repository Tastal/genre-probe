"""比较 Essentia KeyExtractor 的几种调性模板，看哪种在电音上最准。在 WSL 里运行：
   ~/.venvs/genre-probe/bin/python tests/key_profiles.py "/mnt/d/Tag Music Player/testset/beatport"
前 129 首（各曲风均衡）用来挑模板，其余的用来验证，避免对着同一批歌挑出来又在同一批歌上报成绩。
结果存到 key_profiles.json（跑过的不重跑）。"""
import csv, json, re, sys, collections
from multiprocessing import Pool
from pathlib import Path

PROFILES = ["edma", "edmm", "bgate", "braw", "krumhansl", "temperley", "shaath"]
PC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8,
      "A": 9, "A#": 10, "Bb": 10, "B": 11}
KEY_OK = re.compile(r"^[A-G][#b]? (major|minor)$")
TUNE = 129
_ex = None


def work(path: str) -> dict:
    global _ex
    import essentia
    essentia.log.infoActive = False
    import essentia.standard as es
    if _ex is None:
        _ex = {p: es.KeyExtractor(profileType=p) for p in PROFILES}
    audio = es.MonoLoader(filename=path, sampleRate=44100, resampleQuality=4)()
    out = {}
    for p, ex in _ex.items():
        k, s, st = ex(audio)
        out[p] = [k, s, round(float(st), 3)]
    return out


def kind(truth: str, k: str, s: str) -> str:
    tk, ts = truth.split()
    d = (PC[k] - PC[tk]) % 12
    if d == 0:
        return "exact" if ts == s else "parallel"
    if ts != s and d == (3 if ts == "minor" else 9):
        return "relative"
    if ts == s and d in (5, 7):
        return "fifth"
    return "other"


def main() -> None:
    root = Path(sys.argv[1])
    rows = [r for r in csv.DictReader(open(root / "tracks.csv", encoding="utf-8-sig"))]
    out_path = root / "key_profiles.json"
    res = json.loads(out_path.read_text(encoding="utf-8")) if out_path.exists() else {}
    todo = [r["file"] for r in rows if KEY_OK.match(r["key"]) and r["file"] not in res]
    with Pool(8) as pool:
        for i, (f, o) in enumerate(zip(todo, pool.imap(work, [str(root / "audio" / f) for f in todo], chunksize=4)), 1):
            res[f] = o
            if i % 50 == 0 or i == len(todo):
                print(f"{i}/{len(todo)}", flush=True)
                out_path.write_text(json.dumps(res), encoding="utf-8")

    W = {"exact": 1, "fifth": 0.5, "relative": 0.3, "parallel": 0.2, "other": 0}  # MIREX 的加权方式
    for name, part in (("挑模板用的 129 首", rows[:TUNE]), ("验证用的其余歌曲", rows[TUNE:]), ("全部", rows)):
        part = [r for r in part if r["file"] in res and KEY_OK.match(r["key"])]
        print(f"\n{name}（{len(part)} 首有明确的调）")
        for p in PROFILES:
            c = collections.Counter(kind(r["key"], *res[r["file"]][p][:2]) for r in part)
            n = len(part) or 1
            print(f"  {p:10s} 完全对 {c['exact'] / n:5.1%}  同主音大小调错 {c['parallel'] / n:5.1%}  关系调 {c['relative'] / n:5.1%}"
                  f"  差五度 {c['fifth'] / n:5.1%}  其他 {c['other'] / n:5.1%}  加权分 {sum(W[k] * v for k, v in c.items()) / n:.3f}")


if __name__ == "__main__":
    main()

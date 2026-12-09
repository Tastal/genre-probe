"""用 Beatport EDM Key Dataset 建测试集（Zenodo 10.5281/zenodo.1101082，CC BY-SA 4.0，供算法评测用）。
数据集放在 training/data/beatport/。先把 keys.zip、original_metadata.zip 解到 beatport/meta/，audio.zip 放到 beatport/zip/，然后运行：
    python training/scripts/build_beatport.py
它会写出 beatport/tracks.csv，并把用到的音频解到 beatport/audio/<id>.mp3。
曲风和 BPM 是 Beatport 商店里厂牌填的，调是数据集作者人工听过校对的。只有 792 首带曲风，其余不用。"""
import csv, json, random, re, sys, zipfile, collections
from pathlib import Path

import _paths

ROOT = _paths.DATA / "beatport"
KEY_OK = re.compile(r"^[A-G][#b]? (major|minor)$")


def load_meta(p: Path) -> dict | None:
    t = p.read_text(encoding="utf-8", errors="replace")
    try:
        d = json.loads(t)
    except json.JSONDecodeError:  # 少数文件的 JSON 是坏的，只捞需要的几项
        g = re.search(r'"genres":\s*\[(.*?)\]', t, re.S)
        bpm = re.search(r'"bpm":\s*(\d+)', t)
        return {"genre": (re.findall(r'"name":\s*"([^"]+)"', g.group(1)) or [""])[0] if g else "",
                "sub": "", "bpm": int(bpm.group(1)) if bpm else 0, "year": ""}
    date = d.get("date") or {}
    return {"genre": (d.get("genres") or [{}])[0].get("name", ""),
            "sub": ", ".join(s["name"] for s in d.get("sub_genres") or []),
            "bpm": d.get("bpm") or 0,
            "year": str(date.get("released", ""))[:4] if isinstance(date, dict) else ""}


def main() -> None:
    by_genre = collections.defaultdict(list)
    for p in sorted((ROOT / "meta" / "om").rglob("*.json")):
        if "__MACOSX" in p.parts:
            continue
        m = load_meta(p)
        if not m or not m["genre"]:
            continue
        tid, _, name = p.stem.partition(" ")
        artist, _, title = name.partition(" - ")
        kf = ROOT / "meta" / "keys" / "keys" / (p.stem + ".txt")
        key = kf.read_text(encoding="utf-8", errors="replace").strip() if kf.exists() else ""
        by_genre[m["genre"]].append({
            "file": f"{tid}.mp3", "genre": m["genre"], "sub_genre": m["sub"], "title": title, "artist": artist,
            "bpm": m["bpm"] or "", "key": key if KEY_OK.match(key) else "", "key_note": "" if KEY_OK.match(key) else key,
            "year": m["year"], "id": tid, "source": "Beatport EDM Key Dataset (zenodo.1101082)", "licence": "CC BY-SA 4.0"})

    # 各曲风轮流排：前 N 行就是各曲风数量均衡的小测试集
    rnd = random.Random(0)
    for v in by_genre.values():
        rnd.shuffle(v)
    rows, i = [], 0
    while any(i < len(v) for v in by_genre.values()):
        rows += [v[i] for g, v in sorted(by_genre.items()) if i < len(v)]
        i += 1

    zp = ROOT / "zip" / "audio.zip"
    have = set()
    if zp.exists():
        (ROOT / "audio").mkdir(exist_ok=True)
        with zipfile.ZipFile(zp) as z:
            names = {Path(n).name.partition(" ")[0]: n for n in z.namelist()
                     if n.lower().endswith(".mp3") and "__MACOSX" not in n}
            for r in rows:
                out = ROOT / "audio" / r["file"]
                if r["id"] in names and not out.exists():
                    out.write_bytes(z.read(names[r["id"]]))
                if out.exists():
                    have.add(r["id"])
    with open(ROOT / "tracks.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    print(f"{len(rows)} tracks, {len(by_genre)} genres, audio for {len(have)}")
    for g, v in sorted(by_genre.items()):
        print(f"  {len(v):3d} {g}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()

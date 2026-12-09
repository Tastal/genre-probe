"""从 NCS 的公开曲库里按曲风挑测试歌曲，并用官方下载链接下载（厂牌自己标的曲风、BPM、调）。
用法：python build_testset.py        只生成 tracks.csv
      python build_testset.py --download   同时下载到 audio/"""
import csv, json, pathlib, re, sys, time, urllib.request, urllib.error, http.cookiejar

import _paths

HERE = _paths.DATA / "ncs"   # tracks.csv、audio/、ncs_catalog.json 都在这里
QUOTA = {  # NCS 曲风 → 取几首
    **{g: 3 for g in ["Drum & Bass", "Future House", "Melodic Dubstep", "Future Bass", "House", "Bass House",
                      "Progressive House", "Melodic House", "Dubstep", "Trap", "Hardstyle", "Phonk", "Garage",
                      "Electro House", "Tech House", "Deep House", "Trance", "Techno", "Midtempo Bass", "Drumstep",
                      "Brazilian Phonk", "Neurofunk", "Liquid", "Speed Garage", "Future Bounce", "Hyperpop",
                      "Glitch Hop", "Complextro", "Tropical House", "Hardcore", "Big Room House", "Color Bass"]},
    **{g: 2 for g in ["Slap House", "Future Rave", "Jersey Club", "Breakbeat", "UK House", "Future Trap", "Bass Music"]},
    "Riddim": 1,
}

def pick():
    c = json.loads((HERE / "ncs_catalog.json").read_text(encoding="utf-8"))["cols"]
    n = len(c["id"])
    rows = [{k: c[k][i] for k in ("slug", "path", "title", "artist", "genre", "bpm", "key", "len", "downloads", "released")} for i in range(n)]
    out = []
    for genre, q in QUOTA.items():
        cand = sorted((r for r in rows if r["genre"] == genre and 100 <= (r["len"] or 0) <= 420),
                      key=lambda r: -(r["downloads"] or 0))
        seen, got = set(), 0
        for r in cand:  # 同一曲风里每个艺人只取一首，避免一个人的风格代表整个曲风
            a = (r["artist"] or "").split(",")[0].strip().lower()
            if a in seen: continue
            seen.add(a); out.append(r); got += 1
            if got >= q: break
    return out

def main():
    rows = pick()
    for r in rows:
        r["file"] = re.sub(r"[^a-z0-9]+", "-", f'{r["genre"]}--{r["path"].strip("/")}'.lower()).strip("-") + ".mp3"
    with open(HERE / "tracks.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=["file", "genre", "title", "artist", "bpm", "key", "len", "released", "downloads", "path", "slug"])
        w.writeheader(); w.writerows(rows)
    print(len(rows), "tracks,", len({r["genre"] for r in rows}), "genres")
    if "--download" not in sys.argv: return
    audio = HERE / "audio"; audio.mkdir(exist_ok=True)
    # 始终用同一个访客身份，放慢速度；被限速（429）就按对方要求等，等几次还不行就停下，不绕过限制
    jar = http.cookiejar.MozillaCookieJar(str(HERE / "ncs_cookies.txt"))
    try: jar.load(ignore_discard=True)
    except OSError: pass
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    op.addheaders = [("User-Agent", "Mozilla/5.0")]
    gap = float(next((a.split("=")[1] for a in sys.argv if a.startswith("--gap=")), 20))
    ok = fail = 0
    for i, r in enumerate(rows, 1):
        dst = audio / r["file"]
        if dst.exists() and dst.stat().st_size > 500_000: ok += 1; continue
        for attempt in range(5):
            try:
                data = op.open("https://ncs.io/api/download" + r["path"], timeout=180).read()
                jar.save(ignore_discard=True)
                if len(data) < 500_000 or not (data[:3] == b"ID3" or data[0] == 0xFF): raise ValueError(f"not audio ({len(data)} bytes)")
                dst.write_bytes(data); ok += 1
                print(f"[{i}/{len(rows)}] ok {r['file']} {len(data)//1024} KB", flush=True)
                break
            except urllib.error.HTTPError as e:
                if e.code != 429: fail += 1; print(f"[{i}/{len(rows)}] FAIL {r['file']}: {e}", flush=True); break
                wait = int(e.headers.get("Retry-After") or 0) or 120 * (attempt + 1)
                print(f"[{i}/{len(rows)}] 429, Retry-After={e.headers.get('Retry-After')}, waiting {wait}s", flush=True)
                if attempt == 4 or wait > 1800: print(f"STOPPED by rate limit. ok={ok}", flush=True); return
                time.sleep(wait)
            except Exception as e:
                fail += 1; print(f"[{i}/{len(rows)}] FAIL {r['file']}: {e}", flush=True); break
        time.sleep(gap)
    print(f"done ok={ok} fail={fail}")

main()

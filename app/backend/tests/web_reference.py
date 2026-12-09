"""网页版对照用：用本地版 analyze.py 分析一个文件夹里的歌，结果存成 JSON（文件名 → 结果）。
网页版（tools/serve_web.py --songs 同一个文件夹）在浏览器里跑出来的结果用 tests/web_compare.py 对比。

WSL 里运行：python app/backend/tests/web_reference.py media/songs 输出.json（在项目根目录）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import analyze as A  # noqa: E402

AUDIO = {".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".aif", ".aiff"}


def main() -> None:
    folder, out = Path(sys.argv[1]), Path(sys.argv[2])
    names = sys.argv[3:] or sorted(p.name for p in folder.iterdir() if p.suffix.lower() in AUDIO)
    res = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else {}
    for i, name in enumerate(names, 1):
        if name in res:
            continue
        try:
            r = A.analyze(str(folder / name))
            r["beats"] = r.pop("_beats", [])
        except A.AnalysisError as e:
            r = {"error": str(e)}
        res[name] = r
        out.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
        v = (r.get("verdict") or {})
        print(f"[{i}/{len(names)}] {name}: {v.get('level', '')} {v.get('group', r.get('error', ''))}", flush=True)


if __name__ == "__main__":
    main()

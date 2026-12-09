"""在本机预览打包好的网页版（dist/），效果和上线后一样。

在项目根目录运行：

    python app/frontend/tools/serve_web.py  # 打开 http://localhost:8790
    python app/frontend/tools/serve_web.py --songs media/songs   # 测试用：另外把一个歌曲文件夹挂在 /__songs/ 下
    python app/frontend/tools/serve_web.py --songs media/songs --results 结果.json
        # 然后浏览器打开 http://localhost:8790/__test ：把文件夹里的歌逐首在浏览器里分析，结果存到 结果.json，
        # 再用 app/backend/tests/web_compare.py 和本地版（app/backend/tests/web_reference.py）的结果对比
    python app/frontend/tools/serve_web.py --slow 2   # 模拟慢网速：大文件按每秒 2 MB 发，浏览器不缓存（看第一次加载的样子）
只监听本机。
"""
from __future__ import annotations

import argparse
import functools
import json
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

HERE = Path(__file__).resolve().parent.parent
DIST = HERE / "dist"
AUDIO = {".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".aif", ".aiff"}

# /__test：批量测试页。只载入分析脚本（不带版本号，本机预览不缓存），逐首分析 /__songs/ 里的歌
TEST_PAGE = """<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>网页版批量测试</title>
<pre id="log" style="font: 14px/1.6 system-ui, sans-serif; white-space: pre-wrap"></pre>
<script src="/web/analyzer.js"></script>
<script>
(async () => {
  const log = s => { document.getElementById("log").textContent += s + "\\n"; };
  const names = await (await fetch("/__songs/index.json")).json();
  log(`共 ${names.length} 首`);
  const all = {};
  for (const n of names) {
    const blob = await (await fetch("/__songs/" + encodeURIComponent(n))).blob();
    try {
      const r = await GP.analyzeFile(new File([blob], n), () => {});
      all[n] = r;
      log(`${n}：${r.verdict ? r.verdict.level + r.verdict.group : "（不是电子乐）"}，${r.bpm.value} BPM，${r.key.key} ${r.key.scale}，${r.elapsed_sec} 秒`);
    } catch (e) {
      all[n] = { error: String(e && e.message || e) };
      log(`${n}：出错 ${all[n].error}`);
    }
  }
  const res = await fetch("/__results", { method: "POST", body: JSON.stringify(all) });
  log(res.ok ? "完成，结果已保存" : "完成（启动时没加 --results，结果没有保存）");
  document.title = "完成";
})();
</script>
</html>
"""


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm",
                      ".onnx": "application/octet-stream", ".json": "application/json", ".woff2": "font/woff2",
                      ".css": "text/css"}
    songs: Path | None = None
    results: Path | None = None
    slow = 0.0   # MB/s，0 表示不限速

    def copyfile(self, source, outputfile):
        if not self.slow or not self.path.startswith("/web/"):   # 只限速网页版自己的文件（模型等），测试用的歌不限
            return super().copyfile(source, outputfile)
        chunk = 64 * 1024
        while block := source.read(chunk):
            outputfile.write(block)
            time.sleep(len(block) / (self.slow * 1e6))

    def do_POST(self):
        if self.results and self.path == "/__results":
            n = int(self.headers.get("Content-Length") or 0)
            self.results.write_bytes(self.rfile.read(n))
            self.send_response(204)
            self.end_headers()
            return
        self.send_error(404)

    def log_message(self, fmt, *args):  # 安静一点
        pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store" if self.slow else "no-cache")
        super().end_headers()

    def translate_path(self, path):
        p = unquote(path.split("?", 1)[0])
        if self.songs and p.startswith("/__songs/"):
            f = (self.songs / p[len("/__songs/"):]).resolve()
            if self.songs in f.parents:
                return str(f)
            return str(DIST / "__not_found__")
        return super().translate_path(path)

    def send_body(self, body: bytes, ctype: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = unquote(self.path.split("?", 1)[0])
        if self.songs and path in ("/__songs/", "/__songs/index.json"):
            names = sorted(p.name for p in self.songs.iterdir() if p.is_file() and p.suffix.lower() in AUDIO)
            self.send_body(json.dumps(names, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")
            return
        if self.songs and path == "/__test":
            self.send_body(TEST_PAGE.encode("utf-8"), "text/html; charset=utf-8")
            return
        super().do_GET()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--songs", type=Path, default=None, help="测试用的歌曲文件夹，挂在 /__songs/ 下")
    ap.add_argument("--results", type=Path, default=None, help="测试页 POST 到 /__results 的结果存到这个文件")
    ap.add_argument("--slow", type=float, default=0, help="模拟慢网速（MB/s），同时让浏览器不缓存")
    args = ap.parse_args()
    if not (DIST / "index.html").is_file():
        raise SystemExit("dist/ 里还没有网页，先运行 python tools/build_web.py")
    Handler.songs = args.songs.resolve() if args.songs else None
    Handler.results = args.results.resolve() if args.results else None
    Handler.slow = max(0.0, args.slow)
    httpd = ThreadingHTTPServer(("127.0.0.1", args.port), functools.partial(Handler, directory=str(DIST)))
    print(f"网页版预览：http://localhost:{args.port}" + (f"（限速 {args.slow:g} MB/s）" if args.slow else ""), flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()

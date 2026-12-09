"""本地网页服务：拖入音频 → 曲风分析；点“拆轨” → 四轨分层播放。

只监听本机 127.0.0.1，不会把文件传到网上。
上传过的歌和拆出的音轨缓存在 WSL 的 ~/.cache/genre-probe/tracks，只保留最近 15 首。
用法：python server.py [--port 8765] [--open]
"""
from __future__ import annotations

import os

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import traceback
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

import analyze as A

HERE = Path(__file__).resolve().parent
STATIC = HERE.parent / "frontend" / "static"   # 页面和界面文件在 app/frontend/static
INDEX = STATIC / "index.html"
CACHE = Path.home() / ".cache" / "genre-probe" / "tracks"
KEEP_TRACKS = 15
MAX_BYTES = 300 * 1024 * 1024
CHUNK = 1024 * 1024
TRACK_ID = re.compile(r"^[0-9a-f]{16}$")
# 页面用到的静态文件（只发这张表里的名字）
_CSS, _JS = "text/css; charset=utf-8", "text/javascript; charset=utf-8"
STATIC_FILES = {
    "base.css": _CSS, "skin-a.css": _CSS, "skin-c.css": _CSS,
    "app.js": _JS, "stage-a.js": _JS, "stage-c.js": _JS, "stage-c2d.js": _JS, "stage-tracks.js": _JS,
    "index.v2.html": "text/html; charset=utf-8",
    "mark.svg": "image/svg+xml", "favicon.svg": "image/svg+xml", "favicon.ico": "image/x-icon",
    "apple-touch-icon.png": "image/png", "og-image.jpg": "image/jpeg", "wordmark.webp": "image/webp",
}
STEM_URL = re.compile(r"^/api/tracks/([0-9a-f]{16})/((?:drums|bass|other|vocals)(?:\.[a-z]{1,12})?)\.flac$")

_separate_mod = None
_separate_import_lock = threading.Lock()


def _separate():
    """拆轨模块（PyTorch）按需加载，避免拖慢启动。"""
    global _separate_mod
    with _separate_import_lock:
        if _separate_mod is None:
            import separate as S
            _separate_mod = S
    return _separate_mod


def _evict_old_tracks() -> None:
    dirs = sorted((d for d in CACHE.iterdir() if d.is_dir() and TRACK_ID.match(d.name)),
                  key=lambda d: d.stat().st_mtime, reverse=True)
    for d in dirs[KEEP_TRACKS:]:
        shutil.rmtree(d, ignore_errors=True)


def _source_file(track_dir: Path) -> Path | None:
    for p in track_dir.glob("source*"):
        return p
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = "GenreProbe/2"
    allowed_origins: set[str] = set()

    def log_message(self, fmt: str, *args) -> None:  # 默认的访问日志太吵
        pass

    # ---------- 发送 ----------
    def _send(self, status: int, body: bytes, ctype: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, obj: dict) -> None:
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _send_file(self, path: Path, ctype: str) -> None:
        size = path.stat().st_size
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "private, max-age=3600")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with path.open("rb") as f:
            shutil.copyfileobj(f, self.wfile, CHUNK)

    def _origin_ok(self) -> bool:
        # 只接受本页面发来的请求，防止别的网站偷偷调用本机服务
        origin = self.headers.get("Origin")
        if origin and origin not in self.allowed_origins:
            self._json(403, {"error": "不接受来自其他网站的请求"})
            return False
        return True

    # ---------- GET ----------
    def do_GET(self) -> None:
        if self.path in ("/", "/index.html"):
            self._send(200, INDEX.read_bytes(), "text/html; charset=utf-8")
            return
        if self.path == "/api/health":
            self._json(200, {"ok": True})
            return
        if self.path.startswith("/static/"):
            name = self.path[len("/static/"):].split("?", 1)[0]
            ctype = STATIC_FILES.get(name)
            f = STATIC / name
            if ctype and f.is_file():
                self._send(200, f.read_bytes(), ctype)
            else:
                self._json(404, {"error": "not found"})
            return
        m = STEM_URL.match(self.path)
        if m:
            f = CACHE / m.group(1) / "stems" / f"{m.group(2)}.flac"
            if f.is_file():
                self._send_file(f, "audio/flac")
            else:
                self._json(404, {"error": "音轨不存在，可能已被清理，请重新拆轨"})
            return
        self._json(404, {"error": "not found"})

    # ---------- POST ----------
    def do_POST(self) -> None:
        if self.path == "/api/analyze":
            if self._origin_ok():
                self._analyze()
        elif self.path == "/api/separate":
            if self._origin_ok():
                self._separate_track()
        else:
            self._json(404, {"error": "not found"})

    def _analyze(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            self._json(400, {"error": "没有收到文件"})
            return
        if length > MAX_BYTES:
            self.close_connection = True
            self._json(413, {"error": "文件太大（超过 300MB）"})
            return

        name = unquote(self.headers.get("X-Filename") or "upload")
        suffix = Path(name).suffix.lower()
        if not suffix.isascii() or len(suffix) > 10 or not re.fullmatch(r"\.[a-z0-9]+", suffix or "."):
            suffix = ""

        CACHE.mkdir(parents=True, exist_ok=True)
        tmp_path = None
        track_dir = None
        try:
            sha = hashlib.sha1()
            with tempfile.NamedTemporaryFile(dir=CACHE, prefix=".upload_", suffix=suffix,
                                             delete=False) as tmp:
                tmp_path = Path(tmp.name)
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(CHUNK, remaining))
                    if not chunk:
                        break
                    tmp.write(chunk)
                    sha.update(chunk)
                    remaining -= len(chunk)
            if remaining > 0:
                self._json(400, {"error": "文件没有传完整，请重试"})
                return

            track_id = sha.hexdigest()[:16]
            track_dir = CACHE / track_id
            cached = track_dir / "analysis.json"
            result = json.loads(cached.read_text(encoding="utf-8")) if cached.is_file() else None
            if result is not None and result.get("version") != A.ANALYSIS_VERSION:
                result = None       # 旧版本分析出来的缓存，重新分析（拆好的音轨不受影响）
            if result is not None:
                track_dir.touch()
                print(f"  ✓ {name}：使用缓存结果", flush=True)
            else:
                track_dir.mkdir(parents=True, exist_ok=True)
                source = track_dir / f"source{suffix}"
                tmp_path.replace(source)
                tmp_path = None
                result = A.analyze(str(source))
                cached.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
                _evict_old_tracks()
                v = result.get("verdict") or {}
                print(f"  ✓ {name}：{v.get('level', '')} {v.get('group', '')}，"
                      f"{result['bpm']['value']} BPM，用时 {result['elapsed_sec']} 秒", flush=True)

            # 节拍位置也给网页：分轨前放原曲时，画面靠它对齐节奏
            result["beats"] = result.pop("_beats", None) or []
            result["filename"] = name
            result["track_id"] = track_id
            self._json(200, result)
        except A.AnalysisError as e:
            print(f"  ✗ {name}：{e}", flush=True)
            if track_dir and not (track_dir / "analysis.json").exists():
                shutil.rmtree(track_dir, ignore_errors=True)
            self._json(422, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json(500, {"error": f"分析失败（{type(e).__name__}），详情见启动窗口"})
        finally:
            if tmp_path:
                tmp_path.unlink(missing_ok=True)

    def _separate_track(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(min(length, 4096)) or b"{}")
            track_id = str(body.get("track_id", ""))
        except (ValueError, json.JSONDecodeError):
            track_id = ""
        if not TRACK_ID.match(track_id):
            self._json(400, {"error": "参数错误"})
            return
        track_dir = CACHE / track_id
        analysis = track_dir / "analysis.json"
        source = _source_file(track_dir) if track_dir.is_dir() else None
        if not analysis.is_file() or source is None:
            self._json(404, {"error": "找不到这首歌的缓存，请重新拖入文件"})
            return

        info_path = track_dir / "stems.json"
        try:
            info = json.loads(info_path.read_text(encoding="utf-8")) if info_path.is_file() else None
            if info is not None:
                files = [s["file"] for s in info["stems"]] + [c["file"] for s in info["stems"]
                                                              for c in s.get("children", [])]
                if not all((track_dir / "stems" / f).is_file() for f in files):
                    info = None
                elif info.get("engine", "demucs") != _separate().wanted_engine():
                    info = None     # 缓存是另一种拆法拆的（比如旧版只有四轨，或上次细分失败），重拆一次
            if info is None:
                S = _separate()
                beats = json.loads(analysis.read_text(encoding="utf-8")).get("_beats", [])
                print(f"  … 拆轨中：{track_id}", flush=True)
                info = S.separate(source, track_dir / "stems", beats)
                info_path.write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
                print(f"  ✓ 拆轨完成：{info['device']}，用时 {info['elapsed_sec']} 秒", flush=True)
            track_dir.touch()
            for s in info["stems"]:
                s["url"] = f"/api/tracks/{track_id}/{s['name']}.flac"
                for c in s.get("children", []):
                    c["url"] = f"/api/tracks/{track_id}/{c['name']}.flac"
            info["track_id"] = track_id
            self._json(200, info)
        except Exception as e:  # noqa: BLE001
            S = _separate_mod
            if S is not None and isinstance(e, S.SeparationError):
                self._json(422, {"error": str(e)})
            else:
                traceback.print_exc()
                self._json(500, {"error": f"拆轨失败（{type(e).__name__}），详情见启动窗口"})


def _open_browser(url: str) -> None:
    # 在 WSL 里通过 Windows 的 cmd.exe 打开默认浏览器
    cmd = shutil.which("cmd.exe")
    if cmd:
        try:
            subprocess.Popen([cmd, "/c", "start", "", url], cwd="/mnt/c",
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except OSError:
            pass
    webbrowser.open(url)


def main() -> None:
    ap = argparse.ArgumentParser(description="夜棱镜 本地网页服务")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    args = ap.parse_args()

    url = f"http://localhost:{args.port}"
    Handler.allowed_origins = {url, f"http://127.0.0.1:{args.port}"}

    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError:
        print(f"端口 {args.port} 已被占用，可能夜棱镜已经在运行。直接打开 {url}")
        if args.open:
            _open_browser(url)
        sys.exit(0)

    CACHE.mkdir(parents=True, exist_ok=True)
    for leftover in CACHE.glob(".upload_*"):
        leftover.unlink(missing_ok=True)

    print("正在加载曲风模型……", flush=True)
    A._get_models()
    # 拆轨模型在后台预加载，第一次点“拆轨”时就不用等
    threading.Thread(target=lambda: _separate().warm_up(), daemon=True).start()
    print(f"夜棱镜已启动：{url}", flush=True)
    print("关掉这个窗口即可退出。\n", flush=True)
    if args.open:
        threading.Timer(0.3, _open_browser, args=(url,)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

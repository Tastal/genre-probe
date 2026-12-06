"""Render a breakdown video: canvas frames (tools/buildup_video.html) via Playwright, muxed with the
approved build-up audio by ffmpeg. Runs on Windows Python (Playwright + ffmpeg on PATH).

    python tools/render_buildup_video.py <video-data.json> <字幕.json> <audio.flac> <out.mp4>
    python tools/render_buildup_video.py <video-data.json> <字幕.json> --stills <dir> t1 t2 ...
    python tools/render_buildup_video.py <video-data.json> <字幕.json> <audio.flac> <out.mp4> --range a b   (a clip)

video-data.json comes from tools/buildup_video.py (WSL). Caption text lives in 字幕.json, keyed by bar,
so wording changes only need a re-render.
"""
import json
import math
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

FPS = 30
HTML = Path(__file__).with_name("buildup_video.html")


# WebGL pages need the real GPU; without these flags headless Chromium falls back to SwiftShader
GPU_ARGS = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]


def open_page(p, data, cues, cues_dir):
    """cues may name another page ("page", next to this script), an album cover ("cover.image") and an
    outro logo ("outro.logo"); image paths are relative to the 字幕.json folder."""
    html = HTML.with_name(cues["page"]) if cues.get("page") else HTML
    def url(path):
        return (cues_dir / path).resolve().as_uri() if path and (cues_dir / path).exists() else None
    cover_url = url((cues.get("cover") or {}).get("image"))
    logo_url = url((cues.get("outro") or {}).get("logo"))
    b = p.chromium.launch(args=GPU_ARGS)
    pg = b.new_page(viewport={"width": 1080, "height": 1920}, device_scale_factor=1)
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(html.as_uri())
    if errors:
        raise SystemExit("page error: " + errors[0])
    pg.evaluate("([d, c, u, l]) => init(d, c, u, l)", [data, cues, cover_url, logo_url])
    pg.evaluate("Promise.all([document.fonts.ready, window.ready || 1]).then(() => 1)")
    pg.evaluate("renderAt(0)")
    print(f"page {html.name}, cover {'yes' if cover_url else 'placeholder' if cues.get('cover') else 'none'}", flush=True)
    return b, pg


def main():
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    steps = Path(sys.argv[1]).with_name("video-steps.json")      # 16th-step hits for the step lane styles
    if steps.exists():
        data["steps"] = json.loads(steps.read_text(encoding="utf-8"))
    cues = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    with sync_playwright() as p:
        b, pg = open_page(p, data, cues, Path(sys.argv[2]).parent)
        canvas = pg.locator("#c")
        if sys.argv[3] == "--stills":
            out = Path(sys.argv[4]); out.mkdir(parents=True, exist_ok=True)
            for t in sys.argv[5:]:
                pg.evaluate(f"renderAt({float(t)})")
                canvas.screenshot(path=str(out / f"still_{float(t):06.2f}.png"))
            b.close()
            return

        audio, out = sys.argv[3], sys.argv[4]
        i0, n = 0, round(data["duration"] * FPS)
        trim = []
        if "--range" in sys.argv:
            k = sys.argv.index("--range")
            a, z = float(sys.argv[k + 1]), float(sys.argv[k + 2])
            i0, n = round(a * FPS), round(z * FPS)
            trim = ["-ss", f"{i0 / FPS:.6f}", "-t", f"{(n - i0) / FPS:.6f}"]
        ff = subprocess.Popen([
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "image2pipe", "-framerate", str(FPS), "-i", "-",
            *trim, "-i", audio,
            "-map", "0:v", "-map", "1:a",
            "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-r", str(FPS),
            "-c:a", "aac", "-b:a", "320k", "-ar", "44100",
            "-movflags", "+faststart", out,
        ], stdin=subprocess.PIPE)
        t0 = time.time()
        for i in range(i0, n):
            pg.evaluate(f"renderAt({i / FPS})")
            ff.stdin.write(canvas.screenshot(type="png"))
            if i % 150 == 0:
                print(f"frame {i}/{n}  {time.time() - t0:.0f}s", flush=True)
        b.close()
    ff.stdin.close()
    ff.wait()
    print(f"done rc={ff.returncode}  {n - i0} frames  {time.time() - t0:.0f}s  -> {out}")
    sys.exit(ff.returncode)


if __name__ == "__main__":
    main()

"""Linear build-up for breakdown videos (one-off tool, not wired into the site).

The song plays straight through from START_BAR to END_BAR; each stem switches on at a bar line,
nothing loops. Two outputs share one time base (s0 = a few ms before the first kick):

    python tools/buildup_video.py <track_id> audio <out.flac>
    python tools/buildup_video.py <track_id> data  <out.json> [--check <approved.flac>]
    python tools/buildup_video.py <track_id> steps <video-steps.json>     (16th-step hits for step lane styles, plus vocal/sax pitch)

`data` writes per-layer waveform envelopes, beat/bar times and lane switch-on times in video time,
for tools/render_buildup_video.py (runs on Windows with Playwright + ffmpeg).
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 44100
ENV_HZ = 200

# (layer id, stem in cache, bar where the audio switches on, fade-in in beats)
PLAN = [
    ("kick", "drums.kick", 11, 0),
    ("perc", "drums.rest_of_kit", 13, 0),
    ("bass", "bass", 15, 0),
    ("pad", "other.synth", 17, 1),
    ("vocal", "vocals", 19, 1),
    ("sax", "other.saxophone", 21, 0),
]
START_BAR, END_BAR = 11, 31          # play bars 11..30; bar 30 fades out
# A lane lights at the first moment its stem reaches this share of its peak after the gain opens
# (the sax gain opens at bar 21, but the sax first plays as a pickup just before bar 23).
LIGHT_LEVEL = 0.10


def timeline(tid):
    d = Path.home() / ".cache/genre-probe/tracks" / tid
    a = json.load(open(d / "analysis.json"))
    st = json.load(open(d / "stems.json"))
    beats = np.array(a["_beats"])
    bars = beats[st["loop"]["start_beat"] % 4::4]
    beat = float(np.median(np.diff(beats)))

    def load(name):
        x, _ = sf.read(d / "stems" / (name + ".flac"), dtype="float32", always_2d=True)
        return x

    S = {n: load(n) for n in ["drums", "drums.kick", "drums.snare", "bass", "other.synth", "other.saxophone", "vocals"]}
    S["drums.rest_of_kit"] = S["drums"] - S["drums.kick"]
    S["drums.other_perc"] = S["drums.rest_of_kit"] - S["drums.snare"]      # toms, cymbals, rest

    # start a few ms before the first kick transient so its attack is intact
    kick = S["drums.kick"].mean(axis=1)
    g = int(bars[START_BAR] * SR)
    env = np.sqrt(np.convolve(kick[g - 4410:g + 4410] ** 2, np.ones(44) / 44, mode="same"))
    onset = g - 4410 + int(np.argmax(np.maximum(np.diff(env, prepend=env[0]), 0)))
    s0 = onset - int(0.005 * SR)
    s1 = int(bars[END_BAR] * SR)
    return S, beats, bars, beat, s0, s1, st["loop"]["start_beat"] % 4


def step_data(S, beats, phase, s0, s1):
    """Per 16th step (from the tracked beats, bars START_BAR-1 .. END_BAR): hit strength, exact onset
    time and level for each lane.

    The onset is where the 5 ms peak envelope rises most over the max of the previous 30 ms, so a ringing
    kick's own body never counts as the next step's hit. The strength of a hit (2026-12-05) is the level
    it adds: RMS of the 90 ms after the onset minus the 60 ms before it (in power). The peak rise alone
    made a thin rim click look as big as a deep drum, and a kick that follows another look half as strong.
    `rise` is kept in the file for reference."""
    t0 = s0 / SR
    grid = []
    for b in range(START_BAR - 1, END_BAR + 1):
        for j in range(4):
            bi = phase + 4 * b + j
            if bi + 1 >= len(beats):
                break
            for q in range(4):
                grid.append(beats[bi] + (beats[bi + 1] - beats[bi]) * q / 4)
    grid = np.array(grid)
    half = np.diff(grid, append=grid[-1] + (grid[-1] - grid[-2])) / 2

    def per_step(x):
        m = np.abs(x.mean(axis=1))
        n = len(m) // HOP
        e = m[: n * HOP].reshape(n, HOP).max(axis=1)
        prev = np.concatenate([np.zeros(6), np.lib.stride_tricks.sliding_window_view(e, 6).max(axis=1)[:-1]])[:n]
        rise = np.maximum(e - prev, 0)
        mono = x.mean(axis=1)
        hit, ht, lvl, gain = [], [], [], []
        for c, hw in zip(grid, half):
            a, z = int((c - hw) * SR / HOP), int((c + hw) * SR / HOP)
            a, z = max(a, 0), min(z, n)
            if z <= a:
                hit.append(0.0); ht.append(c); lvl.append(0.0); gain.append(0.0); continue
            k = a + int(np.argmax(rise[a:z]))
            i = k * HOP
            after = float(np.mean(mono[i:i + int(0.09 * SR)] ** 2))
            before = float(np.mean(mono[max(i - int(0.06 * SR), 0):max(i - int(0.004 * SR), 1)] ** 2))
            gain.append(max(after - before, 0.0) ** 0.5)
            hit.append(rise[k]); ht.append(k * HOP / SR); lvl.append(float(np.sqrt(np.mean(e[a:z] ** 2))))
        clip = slice(int(s0 / HOP), int(s1 / HOP))
        def norm(v, ref):
            ref = ref or 1.0
            return np.clip(np.round(np.array(v) / ref * 255), 0, 255).astype(int).tolist()
        inside = [t0 <= c < s1 / SR for c in grid]
        hit_ref = float(np.percentile([h for h, ok in zip(hit, inside) if ok], 98))
        gain_ref = float(np.percentile([g for g, ok in zip(gain, inside) if ok], 98))
        lvl_ref = float(np.percentile(e[clip], 99))
        rise_n = np.array(hit) / (hit_ref or 1.0)
        gain_n = np.array(gain) / (gain_ref or 1.0)
        gain_n[rise_n < 0.05] = 0.0                       # no attack inside the step: the level belongs to a neighbour
        return rise_n, gain_n, [round(t - t0, 4) for t in ht], norm(lvl, lvl_ref)

    out = {"t": [round(float(c - t0), 4) for c in grid], "first_bar": START_BAR - 1, "layers": {}}
    # perc = everything but the kick, as heard: the snare and tom stems trade the beat-3 and backbeat hits
    # between them on this song, so the lane does not claim which hit is the snare
    stems = {"kick": "drums.kick", "perc": "drums.rest_of_kit", "bass": "bass", "pad": "other.synth",
             "vocal": "vocals", "sax": "other.saxophone"}
    q = lambda v: np.clip(np.round(np.asarray(v) * 255), 0, 255).astype(int).tolist()
    raw = {lid: per_step(S[stem]) for lid, stem in stems.items()}
    for lid, (rise_n, gain_n, ht, lvl) in raw.items():
        strength = gain_n.copy()
        if lid == "kick":
            # a ghost note is a short click with almost no level; 0.6 x its peak rise keeps it as a small mark
            strength = np.maximum(gain_n, 0.6 * rise_n * (rise_n >= 0.10))
        if lid == "perc":
            # what is left of a kick in the rest-of-kit stem is not a percussion hit
            kick_strong = raw["kick"][1] >= 0.5
            strength[kick_strong & (gain_n < 0.25)] = 0.0
        if lid in ("kick", "perc"):
            # a bump in the tail of a loud hit (gated reverb) one step later is not a new hit
            tail = np.concatenate([[False], strength[:-1] >= 0.7]) & (strength < 0.3)
            strength[tail] = 0.0
        out["layers"][lid] = {"hit": q(strength), "ht": ht, "lvl": lvl, "rise": q(rise_n)}
    # vocal and sax do not follow the 16th grid: give them a pitch track and notes instead
    bars = beats[phase::4]
    out["melody"] = {}
    for lid, stem, bar, _ in PLAN:
        if lid in ("vocal", "sax"):
            out["melody"][lid] = melody(S[stem], s0, s1, bars[bar] - t0)
    return out


MEL_HOP = 441                      # pitch frames at exactly 100 Hz (44100 / 441)


def yin(x, sr, hop, frame=2048, fmin=70.0, fmax=1100.0, thr=0.15):
    """Plain YIN (de Cheveigne & Kawahara 2002): FFT difference function, cumulative-mean normalisation,
    absolute threshold, parabolic interpolation. Frame i's integration window is centred on sample i*hop.
    Checked on synthetic tones (onsets within one frame, pitch within 0.1 Hz). Used only as the
    octave check for Melodia in melody()."""
    x = np.asarray(x, dtype=np.float64)
    W = frame // 2
    pad = np.concatenate([np.zeros(W // 2), x, np.zeros(frame)])
    n = len(x) // hop
    tmin, tmax = int(sr / fmax), int(sr / fmin)
    frames = np.lib.stride_tricks.sliding_window_view(pad, frame)[np.arange(n) * hop]
    cs = np.concatenate([np.zeros((n, 1)), np.cumsum(frames ** 2, axis=1)], axis=1)
    e0 = cs[:, W]
    taus = np.arange(tmax + 2)
    etau = cs[:, taus + W] - cs[:, taus]
    F = np.fft.rfft(frames, 2 * frame, axis=1)
    A = np.fft.rfft(frames[:, :W], 2 * frame, axis=1)
    cross = np.fft.irfft(np.conj(A) * F, axis=1)[:, :tmax + 2]
    d = e0[:, None] + etau - 2 * cross
    dn = np.ones_like(d)
    dn[:, 1:] = d[:, 1:] * np.arange(1, tmax + 2) / np.maximum(np.cumsum(d[:, 1:], axis=1), 1e-12)
    f0, ap = np.zeros(n), np.ones(n)
    for i in range(n):
        row = dn[i]
        cand = np.where(row[tmin:tmax] < thr)[0]
        if len(cand):
            t = tmin + cand[0]
            while t + 1 < tmax and row[t + 1] < row[t]:
                t += 1
        else:
            t = tmin + int(np.argmin(row[tmin:tmax]))
        a, b, c = row[t - 1], row[t], row[t + 1]
        den = a - 2 * b + c
        f0[i] = sr / (t + (0.5 * (a - c) / den if abs(den) > 1e-12 else 0))
        ap[i] = b
    return f0, ap, np.sqrt(e0 / W)


def note_harmonics(mono, a, b, f):
    """Energy at f/2, f, 2f, 3f, 4f (+-3 %) over frames a..b, relative to the strongest of f..3f; None if too short."""
    P = None
    for c in range(a * MEL_HOP, (b + 1) * MEL_HOP - 2048, 882):
        seg = mono[c - 1024: c + 3072]
        if c < 1024 or len(seg) < 4096:
            continue
        X = np.abs(np.fft.rfft(seg * np.hanning(4096))) ** 2
        P = X if P is None else P + X
    if P is None:
        return None
    fr = np.fft.rfftfreq(4096, 1 / SR)
    e = {k: P[(fr > f * k * 0.97) & (fr < f * k * 1.03)].sum() for k in (0.5, 1, 2, 3, 4)}
    mx = max(e[1], e[2], e[3]) or 1.0
    return {k: e[k] / mx for k in e}


def melody(x, s0, s1, t_on, debug=None):
    """Pitch track (midi x10, 0 = unvoiced, 100 Hz, video time) and notes [on, off, midi] for a monophonic
    stem. Notes split where the pitch leaves the note's median by > 0.75 semitone for 30 ms, or at a gap;
    notes under 60 ms fold into the line only. lo/hi = pitch range the lane maps, from where the lane plays.

    Pitch is essentia's Melodia (harmonic summation). YIN alone fails here: where two pitches overlap
    (reverb tail of the last sax note, a doubled vocal a fifth apart) it reports their common period,
    up to three octaves too low with no energy there. Melodia in turn sometimes takes the 2nd harmonic,
    so where YIN sits an octave below it and the spectrum has real energy at that lower pitch, YIN wins."""
    import essentia.standard as es
    mono = x[s0:s1].mean(axis=1)
    fm, _ = es.PitchMelodia(frameSize=2048, hopSize=MEL_HOP, sampleRate=SR)(
        es.EqualLoudness(sampleRate=SR)(mono.astype(np.float32)))
    fy, ap, rms = yin(mono, SR, MEL_HOP)
    n = min(len(fm), len(fy))
    f0, fy, ap, rms = np.array(fm[:n], dtype=np.float64), fy[:n], ap[:n], rms[:n]
    for i in np.where((f0 > 0) & (ap < 0.2))[0]:
        if abs(12 * np.log2(f0[i] / fy[i]) - 12) < 1:
            seg = mono[max(0, i * MEL_HOP - 2048): i * MEL_HOP + 2048]
            if len(seg) < 4096:
                continue
            X = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
            f = np.fft.rfftfreq(len(seg), 1 / SR)
            band = lambda fr: X[(f > fr * 0.97) & (f < fr * 1.03)].sum()
            if band(fy[i]) > 0.3 * band(f0[i]):
                f0[i] = fy[i]
                if debug is not None:
                    debug.setdefault("swapped", []).append(i)
    v = (f0 > 70) & (f0 < 1400) & (rms > 0.05 * np.percentile(rms, 99))
    m = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    m0 = m.copy()
    runs, i = [], 0
    while i < n:
        if not v[i]:
            i += 1; continue
        j = i
        while j + 1 < n and v[j + 1]:
            j += 1
        if j - i + 1 >= 4:
            runs.append((i, j))
        else:
            v[i:j + 1] = False
        i = j + 1
    notes = []
    for i, j in runs:
        r = m[i:j + 1]
        # stray octave frames: fold only short excursions from the local (+-0.25 s) median, so a real
        # leap that is held keeps its pitch
        med = np.array([np.median(r[max(0, k - 25):k + 26]) for k in range(len(r))])
        r = r - 12 * np.round((r - med) / 12) * (np.abs(r - med) > 9)
        r = np.array([np.median(r[max(0, k - 2):k + 3]) for k in range(len(r))])
        m[i:j + 1] = r
        a, k = 0, 0
        while k < len(r):
            if k - a >= 3 and np.all(np.abs(r[k:k + 3] - np.median(r[a:k])) > 0.75) and k + 3 <= len(r):
                notes.append((i + a, i + k - 1)); a = k
            k += 1
        notes.append((i + a, j))
    keep = []
    for a, b in notes:
        if b - a + 1 < 6:
            continue
        p = float(np.median(m[a:b + 1]))
        # per-note check on the averaged spectrum: harmonics at 2f and 4f only means the note is an octave
        # up; real energy at f/2 means f is that pitch's 2nd harmonic, an octave down (same 0.3 rule as the
        # frame swap); nothing at f or 2f means the pitch is not readable here, so the note is not drawn
        e = note_harmonics(mono, a, b, 440 * 2 ** ((p - 69) / 12))
        if e is not None:
            if e[1] < 0.05 and e[2] < 0.05:
                v[a:b + 1] = False; continue
            if e[1] < 0.05 and e[3] < 0.05 and e[2] >= 0.5:
                m[a:b + 1] += 12; p += 12
            elif e[0.5] > 0.3 * e[1]:
                if e[2] < 0.05 and e[3] < 0.05:          # only f/2 and f: either octave fits, leave it out
                    v[a:b + 1] = False; continue
                m[a:b + 1] -= 12; p -= 12
        keep.append((a, b, p))
    heard = m[v & (np.arange(n) / 100 >= t_on)]
    if debug is not None:
        debug["folded"] = np.where(v & (np.abs(m - m0) > 6))[0].tolist()
        debug["mono"] = mono
    return {
        "hz": SR / MEL_HOP,
        "m": [int(round(p * 10)) if ok else 0 for p, ok in zip(m, v)],
        "notes": [[round(a / 100, 3), round((b + 1) / 100, 3), round(p, 2)] for a, b, p in keep],
        "lo": float(np.floor(np.percentile(heard, 3)) - 1),
        "hi": float(np.ceil(np.percentile(heard, 97)) + 1),
    }


def render_audio(S, bars, beat, s0, s1):
    out = np.zeros((s1 - s0, 2), dtype=np.float32)
    for _, stem, bar, fade_beats in PLAN:
        x = S[stem][s0:s1].copy()
        e = max(int(bars[bar] * SR) - s0, 0) if bar > START_BAR else 0
        gain = np.zeros(len(x), dtype=np.float32)
        n_f = max(int(fade_beats * beat * SR) if fade_beats else int(0.01 * SR), 1)
        gain[e:e + n_f] = np.linspace(0, 1, n_f)[: len(gain) - e]
        gain[e + n_f:] = 1
        out += x * gain[:, None]
    f = int((bars[END_BAR] - bars[END_BAR - 1]) * SR)      # fade out across the last bar
    out[-f:] *= np.linspace(1, 0, f)[:, None] ** 2
    out[:int(0.005 * SR)] *= np.linspace(0, 1, int(0.005 * SR))[:, None]
    peak = float(np.abs(out).max())
    if peak > 0.99:
        out *= 0.99 / peak
    return out


HOP = SR // ENV_HZ                  # 220 samples: the true envelope rate is SR / HOP = 200.45 Hz, not 200


def envelope(x):
    """Peak of the mono signal per HOP samples, scaled 0..255 against the clip's 99.9th percentile."""
    m = np.abs(x.mean(axis=1))
    hop = HOP
    n = len(m) // hop
    pk = m[: n * hop].reshape(n, hop).max(axis=1)
    ref = float(np.percentile(pk, 99.9)) or 1.0
    return np.clip(np.round(pk / ref * 255), 0, 255).astype(int).tolist()


def main():
    tid, mode, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
    S, beats, bars, beat, s0, s1, phase = timeline(tid)
    t0 = s0 / SR
    if mode == "steps":
        Path(out_path).write_text(json.dumps(step_data(S, beats, phase, s0, s1)), encoding="utf-8")
        print(f"wrote {out_path}")
        return
    if mode == "audio":
        sf.write(out_path, render_audio(S, bars, beat, s0, s1), SR, subtype="PCM_24")
        print(f"wrote {(s1 - s0) / SR:.3f} s, source {t0:.3f}-{s1 / SR:.3f}s")
        return

    if "--check" in sys.argv:
        approved = sys.argv[sys.argv.index("--check") + 1]
        n = sf.info(approved).frames
        assert n == s1 - s0, f"approved audio has {n} frames, timeline has {s1 - s0}"
        print(f"timeline matches {approved}: {n} frames")

    layers = []
    for lid, stem, bar, fade_beats in PLAN:
        env = envelope(S[stem][s0:s1])
        i0 = 0 if bar <= START_BAR else int((bars[bar] - t0) * SR / HOP)
        lit = next(i for i in range(i0, len(env)) if env[i] >= LIGHT_LEVEL * 255)
        layers.append({"id": lid, "on": lit * HOP / SR, "fade": float(fade_beats * beat), "env": env})
    keep = (beats > t0 - 4) & (beats < s1 / SR + 4)
    data = {
        "track": tid,
        "source_start": t0,
        "duration": (s1 - s0) / SR,
        "env_hz": SR / HOP,
        "beat": beat,
        "beats": [float(b - t0) for b in beats[keep]],
        "bars": {str(k): float(bars[k] - t0) for k in range(START_BAR - 1, END_BAR + 2) if k < len(bars)},
        "start_bar": START_BAR,
        "end_bar": END_BAR,
        "layers": layers,
    }
    Path(out_path).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {out_path}: {data['duration']:.3f} s, source {t0:.3f}s")
    for L in layers:
        print(f"  {L['id']:6s} lights at {L['on']:6.2f}s")


if __name__ == "__main__":
    main()

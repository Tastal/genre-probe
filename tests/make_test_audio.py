"""生成一段 30 秒、128 BPM 的合成四拍底鼓 + 反拍镲 + 锯齿贝斯，用来测试流程是否跑通。

只用来验证 BPM 和整条流程，曲风结果没有意义。
用法：python make_test_audio.py 输出.wav
"""
import sys
import wave

import numpy as np

SR = 44100
BPM = 128.0
SECONDS = 30


def main(out: str) -> None:
    n = SR * SECONDS
    t = np.arange(n) / SR
    beat = 60.0 / BPM
    mix = np.zeros(n)

    kick_len = int(0.25 * SR)
    kt = np.arange(kick_len) / SR
    kick = np.sin(2 * np.pi * (50 + 120 * np.exp(-kt * 30)) * kt) * np.exp(-kt * 12)

    hat_len = int(0.05 * SR)
    rng = np.random.default_rng(0)
    hat = rng.standard_normal(hat_len) * np.exp(-np.arange(hat_len) / SR * 80) * 0.3

    i = 0
    while i * beat < SECONDS:
        k0 = int(i * beat * SR)
        h0 = int((i + 0.5) * beat * SR)
        mix[k0:k0 + kick_len] += kick[: max(0, min(kick_len, n - k0))]
        mix[h0:h0 + hat_len] += hat[: max(0, min(hat_len, n - h0))]
        i += 1

    bass_freq = 55.0 * np.where((t // (beat * 4)) % 2 == 0, 1.0, 1.335)
    saw = 2 * ((t * bass_freq) % 1.0) - 1
    duck = 1 - 0.8 * np.exp(-((t % beat) / beat) * 6)  # 简单的侧链压缩效果
    mix += 0.25 * saw * duck

    mix /= np.max(np.abs(mix)) * 1.1
    pcm = (mix * 32767).astype(np.int16)
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "test_128bpm.wav")

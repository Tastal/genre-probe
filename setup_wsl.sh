#!/usr/bin/env bash
# 在 WSL Ubuntu 里创建独立的 Python 环境、安装依赖、下载模型。只需运行一次。
set -euo pipefail
cd "$(dirname "$0")"
VENV="$HOME/.venvs/genre-probe"

if [ ! -x "$VENV/bin/pip" ]; then
  echo "创建 Python 环境：$VENV"
  python3 -m venv --clear --without-pip "$VENV"
  curl -sSL -m 120 https://bootstrap.pypa.io/get-pip.py -o /tmp/genre_probe_get_pip.py
  "$VENV/bin/python" /tmp/genre_probe_get_pip.py -q
fi

echo "安装依赖……"
"$VENV/bin/pip" install -q -r requirements.txt

echo "下载模型（约 20MB，来自 essentia.upf.edu）……"
mkdir -p models
BASE=https://essentia.upf.edu/models
for p in \
  feature-extractors/discogs-effnet/discogs-effnet-bs64-1.pb \
  feature-extractors/discogs-effnet/discogs-effnet-bs64-1.json \
  classification-heads/genre_discogs400/genre_discogs400-discogs-effnet-1.pb \
  classification-heads/genre_discogs400/genre_discogs400-discogs-effnet-1.json; do
  f="models/$(basename "$p")"
  [ -s "$f" ] || curl -sSL -m 300 -o "$f" "$BASE/$p"
done

# 细分轨的两个小依赖：不带它们自己的依赖装，免得把 PyTorch、numpy 的版本带偏
"$VENV/bin/pip" install -q --no-deps rotary-embedding-torch==0.9.2 beartype==0.23.1

echo "下载细分轨模型（约 1.1GB，社区模型，许可见 README）……"
mkdir -p models/stems
fetch() { [ -s "models/stems/$1" ] || curl -sSL --retry 5 -C - -m 3600 -o "models/stems/$1" "$2"; }
HF=https://huggingface.co/koidn/BS-RoFormer-SW-6stem/resolve/main
AS=https://github.com/nomadkaraoke/python-audio-separator/releases/download/model-configs
fetch BS-Rofo-SW-Fixed.yaml "$HF/BS-Rofo-SW-Fixed.yaml"
fetch BS-Rofo-SW-Fixed.ckpt "$HF/BS-Rofo-SW-Fixed.ckpt"
fetch config_drumsep_mdx23c.yaml "$AS/config_drumsep_mdx23c.yaml"
fetch MDX23C-DrumSep-aufr33-jarredou.ckpt "$AS/MDX23C-DrumSep-aufr33-jarredou.ckpt"
# 第一次用的时候程序会核对两个权重文件的校验值；这一步失败也不影响使用，只是退回四轨

echo "完成。双击 启动曲风探针.vbs 启动。"

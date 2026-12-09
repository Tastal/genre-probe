# 模型训练

曲风模型的训练和评测。路线和进度见 [`docs/曲风模型训练路线.md`](../docs/曲风模型训练路线.md)。

## 文件夹

| 位置 | 内容 |
|---|---|
| `scripts/` | 训练、评测、建数据集的脚本 |
| `results/` | 实验结果，只放汇总数字（进仓库） |
| `data/` | 数据集（不进仓库） |

`scripts/_paths.py` 给出各文件夹的位置，脚本都用它，不写死路径。

## 运行环境

在 WSL Ubuntu 里，用 `~/.venvs/genre-probe` 这个 Python 环境，命令在项目根目录运行。训练另外用到 scikit-learn；特征模型对比用到 transformers 等，见 `scripts/compare_backbones.py` 开头的说明。

会占满 CPU 或显卡的命令，运行前先说明要跑什么、大约多久。

## 脚本

| 脚本 | 作用 | 耗时 |
|---|---|---|
| `eval_testset.py <数据集目录>` | 用测试集检验现在的识别结果 | 约 22 分钟；加 `--report-only` 只重新统计 |
| `key_profiles.py <数据集目录>` | 比较几种调性模板 | 约 1 分钟，占满所有核 |
| `embed_testset.py <数据集目录>` | 存下每个片段的特征，后面试分类头不用再过音频 | 对整个数据集跑特征模型 |
| `probe_testset.py <数据集目录>` | 在存好的特征上试分类头 | — |
| `train_house_head.py data/housex` | 训练 House 子风格分类头，会覆盖 `app/backend/models/house_sub_head.npz` | — |
| `compare_backbones.py check\|extract\|speed\|eval` | 比较几个特征模型 | `extract` 和 `eval` 很重 |
| `build_beatport.py` | 从下载的压缩包建 Beatport 测试集 | — |
| `build_testset.py` | 从 NCS 公开曲库挑歌（见下面的限制，现在不用） | — |

## 数据集（`data/`）

| 文件夹 | 内容 | 用途和限制 |
|---|---|---|
| `beatport/` | Beatport EDM Key Dataset（Zenodo 10.5281/zenodo.1101082，CC BY-SA 4.0），792 首两分钟片段，16 个曲风，2011–2016 年的歌 | 只用于评测。Beatport 的条款禁止用它的内容（含曲风标签）训练模型 |
| `housex/` | HouseX-v2，1035 首，8 类 House 子风格 | 作者说明仅限非商用学术用途 |
| `giantsteps_plus/` | 600 首带调性标注的片段 | 调性评测 |
| `ncs/` | NCS 公开曲库里的 6 首 | NCS 条款禁止用于 AI 测试或训练，不要再用 |

每个数据集目录里的 `embeddings.npz`、`emb_*.npz` 是存下来的特征，`results.json`、`report.csv` 是评测脚本写的逐首结果。

## 结果（`results/`）

| 文件 | 内容 |
|---|---|
| `backbone_compare.json` | 2026-12-09 特征模型对比（EffNet、MAEST、MERT、MuQ、CLAP）的全部数字 |
| `housex_train_log_2026-12-04.txt` | House 子风格分类头的训练日志 |

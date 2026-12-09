# 夜棱镜 Noxprism

电子音乐分析工具：拖入一首歌，给出曲风、BPM、调性，并能分轨演示这首歌是怎么一层层叠起来的。公开网站：noxprism.com。

## 这个仓库里有什么

| 文件夹 | 内容 |
|---|---|
| [`app/`](app/README.md) | 网站和本地版程序。`backend/` 是分析和分轨的 Python 代码，`frontend/` 是页面、浏览器版分析和网站构建 |
| [`training/`](training/README.md) | 曲风模型的训练和评测脚本、实验结果 |
| [`video/`](video/README.md) | 自媒体拆轨视频的渲染工具和制作流程 |
| [`docs/`](docs/) | 训练路线、决策记录、已知问题、调研资料 |

协作规则在 [`AGENTS.md`](AGENTS.md)。

## 不在仓库里的东西

下面这些只留在本机，不上传（体积大、有版权或许可不允许转发）：

| 位置 | 内容 |
|---|---|
| `app/backend/models/` | 模型权重 |
| `app/frontend/dist/` | 网站构建结果 |
| `training/data/` | 数据集 |
| `video/projects/` | 每期视频的素材和成片 |
| `media/songs/` | 测试用歌曲 |
| `archive/` | 已经结束的试验 |

## 许可

代码是 AGPL-3.0（见 [`LICENSE`](LICENSE)）。模型各有各的许可，多数只能非商用，详见 [`app/README.md`](app/README.md) 的"许可"一节。

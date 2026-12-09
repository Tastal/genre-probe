# 自媒体视频

拆轨视频：选一首歌，把鼓、贝斯、人声等一层层叠上去，到高潮时合在一起，同时讲这个曲风的特点。

**做新一期之前先读 [`制作流程与经验.md`](制作流程与经验.md)**，做完后把新的经验补进去。

## 文件夹

| 位置 | 内容 |
|---|---|
| `tools/` | 渲染工具 |
| `projects/<歌名>/` | 每期的素材、字幕、成片（不进仓库） |
| `制作流程与经验.md` | 流程、文案写法、踩过的坑 |

每期文件夹里：根目录只放渲染要用的文件和文档，`发布/` 放成片、封面、文案，`存档/` 放旧版本和过程文件。`存档/分轨缓存/` 不要删，重新渲染要靠它。

## 工具（`tools/`）

| 文件 | 作用 | 在哪运行 |
|---|---|---|
| `buildup_video.py` | 从分好的轨出音频和画面数据（`audio`、`data`、`steps`） | WSL |
| `render_buildup_video.py` | 把数据和字幕渲染成视频；`--stills` 只出静帧 | Windows 的 Python（Playwright + ffmpeg），整片约 13 分钟 |
| `buildup_video*.html`、`buildup_*.js` | 画面本身，由渲染脚本加载。用哪个页面写在每期 `字幕.json` 的 `"page"` 里 | — |
| `extra_stems.py` | 从"其他"层里再分出一件乐器（如萨克斯），结果另存到 `projects/` | WSL，需要 16 GB 以上显存 |

命令在项目根目录运行，例如：

```
python video/tools/render_buildup_video.py "video/projects/<歌名>/video-data.json" "video/projects/<歌名>/字幕.json" --stills <输出目录> 30
```

分轨来自本地版程序的缓存（WSL 的 `~/.cache/genre-probe/tracks`，只留最近 15 首），所以要先在本地版里把这首歌分好轨。

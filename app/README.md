# 夜棱镜 Noxprism

（原名曲风探针。）

这里是网站和本地版程序，在项目的 `app/` 文件夹里：`backend/` 是分析和分轨的 Python 代码，`frontend/` 是页面、浏览器版分析和网站构建。本文里的文件路径都相对 `app/`；命令除非另有说明，都在项目根目录运行。

拖入一首电音，给出：大曲风占比、细分风格分数、BPM、调性（含 Camelot 调号）。
再点 **“分轨”**，把歌拆成 鼓 / 贝斯 / 其他 / 人声 四轨，演示它是怎么一层层叠起来的；
每一轨还能按这首歌的实际情况再细分（底鼓、军鼓、镲片、超低频、钢琴、吉他……）。
全部在本机处理，文件不会上传到网上。

## 使用

1. 双击 `启动夜棱镜.vbs`，不会弹出任何窗口，十几秒后自动打开浏览器（地址 http://localhost:8765）。服务在后台一直运行，关掉网页不影响；要彻底退出，双击 `停止夜棱镜.vbs`。启动失败时原因记在 `backend/server.log`。（`start.bat` 是带命令行窗口的旧方式，排查问题时用。）
2. 把音频文件拖进页面，或点击选择（一次一首，新拖进来的替换旧的）。几秒后出曲风结果；画面下面马上出现播放键和进度条，可以直接听原曲、拖进度条。
3. 想看分轨再点“分轨”，GPU 上一般 20–40 秒（九分钟的长歌约 1 分钟）。分轨完成时如果原曲正在放，就从同一个位置接着放（自由混音）；没在放就从头开始逐层叠加。
   原曲播放时画面也跟着动：还没有分好的四轨，就把原曲按频段当四层画（鼓的位置放整首，贝斯 = 160 Hz 以下，其他 = 160–4000 Hz，人声 = 4000 Hz 以上），节拍位置由服务器分析时给出。所以分轨前画面里的“人声”其实是高频，分轨后才是真正的四轨。
4. 用完双击 `停止夜棱镜.vbs`。

支持 MP3 / FLAC / WAV / M4A / OGG 等普通格式。网易云 `.ncm` 等加密格式无法分析。

### 两种播放模式

- **逐层叠加**：自动挑一段 4 小节（16 拍）的循环段，优先选响亮、并且鼓 / 贝斯 / 其他都在的段落（通常是 drop）。第 1 遍只有鼓，之后每遍加一轨，全部叠加后再完整循环一遍，然后接着往下播放。循环段里没有声音的轨（比如这段没有人声）会跳过。
- **自由混音**：整首播放，点轨道名开关这一轨，点“独奏”只听这一轨，拖进度条跳转。
  轨道旁边有“细分”的，点开后这一轨拆成几层，每层可以单独开关；点“收起”恢复成一整轨。

### 细分层是怎么来的

每首歌分出的层不一样，这首歌里没有的层不会出现：

| 轨 | 可能出现的细分层 | 怎么分的 |
|---|---|---|
| 鼓 | 底鼓、军鼓 / 拍手、通鼓 / 打击乐、镲片、其余鼓声 | 鼓组模型（MDX23C DrumSep） |
| 贝斯 | 超低频、中频贝斯 | 按频率分，约 80–140 Hz 平滑过渡；一头几乎没东西时不分 |
| 其他 | 吉他、钢琴 / 键盘、合成器及其他 | 主模型（BS-Roformer-SW）；没有吉他和钢琴时不分 |
| 人声 | 暂不细分 | |

- 一层要单独列出来，得在全曲至少 5% 的时间（或累计 12 秒以上）有声音，而且不是太小声。门槛写在 `backend/separate.py` 开头。
- 每一轨下面的几层加起来严格等于这一轨，四轨加起来严格等于原曲。模型分出的几轨加起来和原曲会差一点点，这点差按“当时哪一轨更响”分回各轨。
- “钢琴 / 键盘”也会收进电钢琴和类似钢琴的合成器音色。合成器里的主旋律、铺底、弦乐现在分不开，都在“合成器及其他”里。
- 细分层只在自由混音里用；逐层叠加和画面仍然按四轨。

## 两套界面方案（对比用）

公开网站只用 C 轨道的“涟漪”画面，没有切换开关（`frontend/web/site.json` 里设的）。本地版页面右上角可以切换，播放中切换不会打断声音。整页只有顶部一个画面：拖入歌、出结果后它就变成这首歌（按频段画），点“分轨”后换成真正的四轨并开始播放。

- **A 套印**：纸面 + 四色油墨。鼓是洋红的圆，其他是黄色光芒，贝斯是蓝色水面，人声是黑色地平线。
- **C 轨道**：3D 场景铺满整个窗口，可以用鼠标拖动旋转、滚轮缩放，文字和控件是浮在上面的小窗。四条音轨是四条同心的环，指针扫过的地方最亮，过去的部分慢慢淡出。右上角还能选六种画面：涟漪、辉光（同心环），以及四个只画音轨的画面：叠片（每层一片印着波形的薄片，drop 时合成一片）、山脊（每轨现在的四小节在前，之前的往后退）、琴弦（弦的形状就是这一轨此刻的波形）、轨道格（每一下敲击是一个色块，流过指针时亮起）。

逐层叠加的规则：只让听得清的层（鼓、贝斯、人声，没有的自动跳过）单独亮相，每层 4 小节，进来前用一小节渐入；这些层走完后是“全部”，正好落在 drop 上，“其他”在这时一起进来，然后一路播下去。

升级前的旧页面保留在 `frontend/static/index.v2.html`（地址 `/static/index.v2.html`）。

## 结果怎么看

- **大字**：占比最高的大类。House 歌如果子风格有把握（见下），大字下面直接写子风格，比如“House / Tech House”。
- **曲风**：把 400 种风格里的电子类风格归成 House、Techno、Trance、Bass、Drum & Bass、Hard Dance 等大类后的占比，加起来是 100%，显示前三名。
- **细分风格**：只有一栏，前三名，来源分两种：
  - 大类是 House 时，用自己训练的 House 子风格分类头（还在试验），在 8 类里选：Big Room、Bass House、Future House、Future Rave、Slap House、Progressive House、Deep House、Tech House。是概率，加起来接近 100%。最高一项不到 50% 时算拿不准，大字下面不写子风格，只在细分风格里列出。这 8 类是 2020 年前后的新派 House，老式的 House、Electro House、2010 年代的 Deep House 不在里面，会被硬归到某一类。
  - 其他大类用 Discogs 模型对每个风格单独打的分（0–100%），一首歌可以同时属于好几个风格，所以加起来不等于 100%。和大类同名的那项（比如 Trance 歌里的“Trance”）不显示。
- **BPM**：可信度“低”时，真实速度可能是显示值的一半或两倍。
- 电子乐成分低于 50% 时会提示“可能不是电子乐”。

## 已知限制

- 细分风格来自 Discogs 的分类体系，**没有** Future Bass、Riddim、Color Bass、Rawstyle 等新派风格（找不到带标注的公开数据）。Big Room、Bass House 等 House 子风格由另一个自己训练的分类头给出，见上。
- 拆轨和 ComfyUI 之类的 AI 程序共用显卡。别的程序把显存占满时，拆轨会慢十几倍（实测一首 3 分 40 秒的歌从约 30 秒变成 8 分多钟），关掉那个程序就恢复。
- 合成器主旋律、铺底、弦乐、音效分不开；人声的主唱和和声也还没分。
- 没有显卡，或者 `backend/models/stems/` 里没有权重时，自动退回只有四轨的 Demucs。想强制只用四轨，把 `backend/run.sh` 里 `export GENRE_PROBE_STEMS=demucs` 那行开头的 `#` 去掉，停止再启动；已经分过的歌再点一次“分轨”会按新的方式重拆。
- 许可：曲风模型是 CC BY-NC-SA 4.0，**仅限非商用**。House 子风格分类头（`backend/models/house_sub_head.npz`）是用 HouseX-v2 数据集（Hugging Face `Gariscat/HouseX`，作者说明仅限非商用学术用途）训练的，同样只适合自己用。细分轨的主模型 BS-Roformer-SW 是社区模型，原作者没有写许可（Hugging Face 上标的是 unknown）；鼓组模型 MDX23C DrumSep 在 Intel 的镜像页写的是 CC BY-NC-SA 4.0。两个都只适合自己用。模型定义代码来自 ZFTurbo/Music-Source-Separation-Training（MIT，在 `backend/vendor/msst/`）。Demucs 代码是 MIT，权重页面没有单独写许可。

## 缓存

上传过的歌、分析结果和拆出的音轨缓存在 WSL 的 `~/.cache/genre-probe/tracks`，只保留最近 15 首（每首一两百到五六百 MB），再拖入同一首会直接用缓存。

## 运行环境

- 运行在 WSL Ubuntu 里（Essentia 没有 Windows 版），Python 环境在 WSL 的 `~/.venvs/genre-probe`。
- 拆轨用 PyTorch + CUDA，走 RTX 4090；没有显卡时会自动改用 CPU（会慢很多）。
- 重新安装：在 WSL 里进入 `app/backend`，运行 `bash setup_wsl.sh`（PyTorch 和 CUDA 库要下载好几 GB，细分轨模型约 1.1 GB）。

## 网页版（公开网站）

只有曲风识别（含 BPM、调性），在访客自己的浏览器里算，歌不上传，不需要服务器算力。分轨按钮点了弹出“分轨即将上线”的提示框，并记一次点击（填了百度统计 ID 才会发出去）。

- 和本地版用同一套模型和算法：曲风是 Discogs-EffNet 的官方 ONNX 版（onnxruntime-web 运行），mel 频谱用 JS 照 Essentia 的算法重写；BPM、节拍、调性用 essentia.js。两个后台线程同时算（曲风一个、节拍和调性一个），一首 3–4 分钟的歌在台式机上约 4–5 秒。
- 和本地版对比（16 首，2026-12-05）：44.1 kHz 的歌结论、曲风、细分、BPM、调性完全一样；48 kHz 的歌浏览器解码时会先转成 44.1 kHz，分数差 0.005 以内，结论都一样，其中一首 BPM 差 2（139.8 / 141.9）。
- 第一次分析要下载约 35 MB（模型 18 MB + onnxruntime 15 MB + essentia 2 MB），之后浏览器会缓存。
- 不需要跨源隔离（COOP/COEP）响应头，不依赖 SharedArrayBuffer。只在电脑上的 Chrome 内核浏览器里测过，Safari 和手机真机还没测。

步骤：

1. 准备模型文件（只需一次，WSL 里，需要 onnx、onnxruntime、essentia）：先从 https://essentia.upf.edu/models/feature-extractors/discogs-effnet/ 下载 `discogs-effnet-bsdynamic-1.onnx` 放进 `backend/models/`，再运行
   `~/.venvs/genre-probe/bin/python app/frontend/tools/make_web_model.py`，生成到 `frontend/web/models/`。
2. 设置在 `frontend/web/site.json`：名称（`title` 夜棱镜、`title_en` Noxprism、浏览器标签上显示的 `page_title`）、简介、网址（`site_url`，绑定域名后填 `https://域名`，填了才生成分享链接用的标题和预览图）、外观（`skin` 是 `"a"` 或 `"c"`，C 的画面是 `cstyle`；现在是 C 涟漪）、是否保留“设计方案”和“画面”切换（`keep_switch`）、百度统计 ID（`baidu_tongji`）、源代码地址（`source_url`，用了 AGPL 的 essentia.js，要公开网页源代码；现在是 https://github.com/Tastal/noxprism ，显示在“模型与开源许可”页）。
   标志原图是 `brand/noxprism-logo.png`，带名字的各种排法（横排、竖排，中文、英文、中英文，透明底）在 `brand/lockups/`。换了标志后运行 `python app/frontend/tools/make_icons.py`（需要 Pillow），重新生成 `frontend/static/` 里的网页标题图 `wordmark.webp`（横排中文）、文字版标题旁的小标志 `mark.svg`、浏览器小图标 `favicon.svg` / `favicon.ico`、iPhone 主屏图标 `apple-touch-icon.png` 和分享预览图 `og-image.jpg`（竖排中英文）。小图标是照原图构图重画的粗线版，原图的细线缩小后看不清。
3. 打包：`python app/frontend/tools/build_web.py`（Windows 或 WSL 的 Python 都行），生成纯静态网站 `frontend/dist/`。
   改了页面上的中文以后，先运行 `python app/frontend/tools/make_web_fonts.py`（需要 `pip install fonttools brotli`），重新生成自带的中文字体 `frontend/web/fonts/noto-serif-sc-ui.woff2`（Noto Serif SC 里只留界面用字，约 80 KB）；不重新生成时，新加的字会退回系统字体。
4. 本机预览：`python app/frontend/tools/serve_web.py`，打开 http://localhost:8790。加 `--slow 2` 模拟每秒 2 MB 的网速，看第一次加载的样子。
5. 上线：把 `frontend/dist/` 整个上传到静态托管（EdgeOne Pages、Cloudflare Pages 等）。`frontend/dist/_headers`（Cloudflare）和 `frontend/dist/edgeone.json`（EdgeOne）里是缓存设置：页面每次检查更新，脚本和模型缓存一周（网址带版本号，内容一变就换网址）。`edgeone.json` 的格式还没在 EdgeOne 上验证过，上线后要看一下 `index.html` 的响应头里是不是 `Cache-Control: no-cache`。

和本地版对比结果（改了分析代码后要做）：

```
# WSL 里，用本地版分析一个文件夹
~/.venvs/genre-probe/bin/python app/backend/tests/web_reference.py media/songs 本地.json
# 打包后启动预览，浏览器打开 http://localhost:8790/__test ，跑完结果存到 网页.json
python app/frontend/tools/serve_web.py --songs media/songs --results 网页.json
python app/backend/tests/web_compare.py 本地.json 网页.json
```

## 许可

- 代码：AGPL-3.0（见项目根目录的 `LICENSE`）。网页版用了 AGPL 的 essentia.js，所以整个项目也用 AGPL。
- 模型不在这个许可里，各有各的许可，都只能非商用：曲风模型 Discogs-EffNet 是 CC BY-NC-SA 4.0；House 子风格分类头（`frontend/web/models/house_sub_head.json`）用 HouseX 数据集训练，数据集仅限非商业学术用途；分轨模型见上面“已知限制”。
- 其他：onnxruntime-web 是 MIT（`frontend/web/vendor/ort/`），essentia.js 是 AGPL-3.0（`frontend/web/vendor/essentia/`），字体 Anybody、Cormorant Garamond 是 SIL OFL 1.1，`backend/vendor/msst/` 是 MIT。
- 仓库里没有 `backend/models/`（几 GB，许可也不允许转发），本地版用 `backend/setup_wsl.sh` 下载，网页版按上面“网页版”第 1 步准备。

## 文件

| 文件 | 作用 |
|---|---|
| `backend/analyze.py` | 曲风、BPM、调性分析 |
| `backend/separate.py` | 拆四轨和细分层、判断每层有没有、挑循环段、生成波形数据 |
| `backend/finestems.py` | 细分轨用的两个模型（载入、校验、切块推理）和按频率分贝斯 |
| `backend/vendor/msst/` | 两个模型的定义文件（来自 ZFTurbo/Music-Source-Separation-Training，MIT） |
| `backend/server.py` | 本地网页服务（只监听 127.0.0.1） |
| `frontend/static/index.html` | 页面骨架 |
| `frontend/static/app.js` | 共用逻辑：上传、结果、拆轨、音频播放、给舞台提供每帧数据 |
| `frontend/static/base.css`、`frontend/static/skin-{a,c}.css` | 共用结构 + 两套方案各自的样式 |
| `frontend/static/stage-a.js`、`frontend/static/stage-c.js`、`frontend/static/stage-c2d.js` | 两套方案的画面（C 是 WebGL 3D，c2d 是不支持 WebGL 时的备用） |
| `frontend/static/stage-tracks.js` | C 的另外四个画面：叠片、山脊、琴弦、轨道格 |
| `brand/noxprism-logo.png`、`brand/lockups/`、`frontend/static/wordmark.webp`、`frontend/static/mark.svg`、`frontend/static/favicon.*`、`frontend/static/apple-touch-icon.png`、`frontend/static/og-image.jpg` | 标志原图和带名字的各种排法，以及由它们生成的标题图、小标志、各尺寸图标、分享预览图（`frontend/tools/make_icons.py`） |
| `启动夜棱镜.vbs` / `停止夜棱镜.vbs` | 无窗口一键启动 / 停止 |
| `start.bat` / `backend/run.sh` | 带命令行窗口的启动 / WSL 启动脚本 |
| `backend/setup_wsl.sh` / `backend/requirements.txt` | 安装环境和下载模型 |
| `backend/models/` | （不在仓库里）Essentia 曲风模型文件；`backend/models/stems/` 是细分轨的权重（Demucs 模型由程序自动下载到 Hugging Face 缓存） |
| `frontend/web/analyzer.js` | 网页版：解码音频、降采样，交给两个后台线程，拼出结果 |
| `frontend/web/analyzer-worker.js`、`frontend/web/rhythm-worker.js` | 网页版的两个后台线程：曲风（mel 频谱 + 模型 + 汇总）；BPM、节拍、调性 |
| `frontend/web/site.json`、`frontend/web/site.js`、`frontend/web/about.html`、`frontend/web/fonts/` | 网页版设置、点击统计、“模型与开源许可”页、自带的字体（西文两套 + 只含界面用字的 Noto Serif SC） |
| `frontend/web/models/`、`frontend/web/vendor/` | 网页版的模型文件（`frontend/tools/make_web_model.py` 生成）；onnxruntime-web 和 essentia.js |
| `frontend/tools/make_web_model.py`、`frontend/tools/make_web_fonts.py`、`frontend/tools/make_icons.py`、`frontend/tools/build_web.py`、`frontend/tools/serve_web.py` | 准备网页版模型、生成界面用的中文字体子集、生成图标、打包到 `frontend/dist/`、本机预览和批量测试 |
| `backend/tests/` | 程序自检脚本：网页版和本地版对比（`web_reference.py`、`web_compare.py`）、合成测试音频、启动检查、命令行拆轨、循环段检查、分轨实测（`bench_stems.sh`、`split_songs.sh`）、切试听片段（`make_listen_clips.sh`）。准确率评测和训练的脚本在项目根目录的 `training/scripts/` |

## 准确率评测

评测和训练的脚本在项目根目录的 `training/scripts/`，数据集在 `training/data/`（不在仓库里），说明见 `training/README.md`。下面的命令在项目根目录运行。

测试集在 `training/data/beatport/`：Beatport EDM Key Dataset（Zenodo 10.5281/zenodo.1101082，CC BY-SA 4.0）里
带商店曲风的 792 首两分钟片段，16 个曲风，另有人工校对的调。由 `training/scripts/build_beatport.py` 生成。

```
~/.venvs/genre-probe/bin/python training/scripts/eval_testset.py training/data/beatport
~/.venvs/genre-probe/bin/python training/scripts/key_profiles.py training/data/beatport
```

第一条约 22 分钟，逐首结果写到测试集目录的 `report.csv`；第二条比较几种调性模板，约 1 分钟。
改了 `backend/analyze.py` 之后第一条要加 `--fresh`，否则读到的是上次存下的结果。
2026-12-03 的结果（存为测试集目录里的 `results_baseline_2026-12-03.json`）：大类 72%（537/741），BPM 96%，调 46%。
当时调性用 edma 模板，之后改成 braw：大小调判反的情况少了一半左右，改后的成绩还没重跑。

### House 子风格分类头

数据在 `training/data/housex/`（HouseX-v2，1035 首整曲，8 类）。重新训练（需要 scikit-learn，只有训练时用）：

```
~/.venvs/genre-probe/bin/python training/scripts/train_house_head.py training/data/housex
```

2026-12-04 的结果：5 折交叉验证 79.7%（同一艺人的歌只在同一折），作者划分的验证集 79.6%。最高概率 ≥ 50% 的占 83%，其中 86% 判对。
各类：Progressive House 87%、Big Room 85%、Slap House 81%、Future Rave 80%、Bass House 79%、Future House 76%、Tech House 74%、Deep House 73%。
拿 2011–2016 年的 Beatport 片段交叉检查：Tech House 69% 判对，但那个年代的 Deep House 只有 31%、Progressive House 20% 落在同名类里——老歌不适用。
改了分析逻辑后把 `backend/analyze.py` 里的 `ANALYSIS_VERSION` 加一，服务会把缓存的旧结果重新分析。

不要用 NCS 的音乐做评测或训练：它的条款禁止用于测试或训练 AI，也禁止自动批量下载。

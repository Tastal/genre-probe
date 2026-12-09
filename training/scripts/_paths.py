"""训练和评测脚本共用的路径。全部从这个文件自己的位置推算，项目文件夹改名或换盘符都不用改。"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]      # 项目根目录
BACKEND = ROOT / "app" / "backend"              # analyze.py 等程序代码，以及 models/
DATA = ROOT / "training" / "data"               # 数据集（不进仓库）
RESULTS = ROOT / "training" / "results"         # 实验结果（汇总数字，进仓库）

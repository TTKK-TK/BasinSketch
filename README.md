# BasinSketch · 流域地形台

在地图上挖低一格，看看水会从哪里流出去。BasinSketch 可以编辑高程、追踪流路、提取带坐标的河网；浏览器和命令行共用同一个 C17 / WebAssembly 内核。

**[打开流域地形台](https://ttkk-tk.github.io/BasinSketch/)**　·　[下载示例高程](examples/demo.asc)　·　[计算方法](docs/ALGORITHM.md)　·　[命令行](docs/CLI.md)

网页和命令行都可以打开单波段 GeoTIFF，再把原地形、填洼高程、填深、汇入格数或出口编号带回 GIS。在 10 米格距的原创示例中，点第 10 列、第 14 行，原地面为 126 m，填洼面为 152 m。5 种浏览器导出均由 GDAL 重新读取过。[下载示例 GeoTIFF](examples/terrace-utm.tif) · [支持的文件与坐标系](docs/GEOTIFF.md)

![桌面版地形台，默认河谷的河网、选格和填深](docs/preview.png)

**[试挖一条新水路](https://ttkk-tk.github.io/BasinSketch/contrast/)**。在一个双出口盆地里，把东侧垭口从 16 米降到 8 米，只改一格就让盆底 25 格转向另一个出口。也可以导入两份配准好的地形，下载转移表和变化地图。[指标与复现命令](docs/CONTRAST.md)

**[查看洼地能蓄多少水](https://ttkk-tk.github.io/BasinSketch/storage/)**。示例河谷有 5 处洼地，填到各自溢流水位合计 6,992,531.25 立方米。选一处调水位，可查看淹没面积、蓄水量和代表溢流路径，也可导出完整曲线。[公式、手算示例与核验](docs/STORAGE.md)

## 在地图上试一遍

1. 打开网页，默认选中西南洼地的第 28 列、第 56 行。地面是 **145.27 米**，水要越过 **218.78 米**的溢流高度才能排出。切到「洼深」，两者相差的 **73.51 米**会显示在右侧。
2. 看下面的纵剖面。这条路径经过 48 格，终点在第 59 列、第 78 行。切回地形图，用「挖低」点一个格子，再按「撤销」，两次结果可以逐格核对。地图获得键盘焦点后也可以用方向键选格。
3. 将「上游至少」设为 **60 格**。默认地形可提取 **45 条河段、20 个交汇点**，最高为四级。下载河段 CSV 或 WKT，坐标与原始栅格一致。

网页显示的列和行从 1 数起。命令行与 CSV 的行列从 0 数起。示例是程序生成的 110 × 78 格河谷，每格边长 25 米。

## 在自己的电脑上运行

安装 Node.js 20 或更新版本，从仓库根目录运行以下命令。网页、分析内核和示例已随源码提供。

```sh
node tools/serve.mjs
node tools/basin.mjs examples/demo.asc --format json --cell 27,55
node tools/basin.mjs examples/demo.asc --format network-wkt --stream-min 60 > streams.wkt
node --test
```

启动后打开 <http://127.0.0.1:4177>。导入本地 ASC 后，浏览器在工作线程里计算。最大支持 1,048,576 格，外边界及与缺失值相邻的有效格视为出口。水平坐标沿用原栅格，垂直高程按米读取。

| 想了解哪一部分 | 实现与核验 |
| --- | --- |
| 填到多高才排得出去 | [原生 C 与独立小网格算法逐格核对](tests/core_test.c)，包含洼地、平地、缺失值和 450 张随机小网格。 |
| 河道怎样分级、量长度 | [河网和剖面说明](docs/NETWORK.md)列出河段边界、分级方法和距离单位。[测试](tests/network.test.mjs)核对河段是否覆盖每条流向边。 |
| 栅格怎样和地理坐标对应 | [输入格式](docs/GRID.md)说明左下角与格中心两种坐标、厘米取整和缺失值。[地图交互](docs/MAP.md)说明图层与键盘操作。 |

**English.** Edit an elevation raster, follow individual drainage paths, inspect depressions and export georeferenced stream reaches. A deterministic C17 Priority-Flood and D8 kernel runs natively or in WebAssembly. The synthetic valley, reference implementations and reproducible tests are included.

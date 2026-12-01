# ASCII 高程栅格

BasinSketch 读取 ESRI ASCII Raster 的文本标头和单波段数值。第一批 `ncols` 个数是最北的一行，每行从西到东；定位坐标描述左下格。数据区可以换行或按空格连续排列。`xllcorner/yllcorner` 和 `xllcenter/yllcenter` 分别表示左下角与左下格中心，两轴须采用同一约定。格式本身没有坐标参考系字段。[Esri ASCII 栅格格式说明](https://desktop.arcgis.com/en/arcmap/latest/manage-data/raster-and-images/esri-ascii-raster-format.htm)

`parseASCII(text)` 返回 `cols`、`rows`、`elevation`、`cellSize` 和标头元数据。`elevation[row * cols + col]` 是有符号整数厘米，行列下标从 0 开始。`xll`、`yll` 保留标头的坐标类型，`xllCorner`、`yllCorner` 是统一换算后的左下角。坐标与 `cellSize` 沿用输入的平面单位，应用按米解释水平尺度。

## 数值与缺失格

- 文件内的高程按**米**解释，读取时从十进制原文换算为厘米。恰好半厘米时向远离零的方向取整：`1.005` 得 101 厘米，`−1.005` 得 −101 厘米。
- 先比较原样十进制数值，再量化高程。`-9999` 和 `-9.999e3` 是同一个缺失标记；`-9999.001` 是不同数值。省略 `NODATA_value` 时采用 −9999。内存中的缺失格统一为 `-2147483648`。
- `writeASCII(grid)` 输出的每行对应一个栅格行，普通高程最多保留两位小数。如果某个真实格量化后与原缺失标记恰好相同，就改用有效高程范围外的 `-10000001` 米作为输出缺失标记，避免在下次读取时丢失数据。
- 栅格每轴最多 2048 格，总计最多 1,048,576 格。普通格量化后不得超过 ±1,000,000,000 厘米。解析器拒绝多余或缺少的格、重复标头、非数值、坐标范围溢出，以及无法在坐标精度上区分相邻格的输入。

## 原创示例地形

`examples/demo.asc` 是数学函数生成的 110×78 模拟地形，方格边长 25 米。主槽蜿蜒向南，左右两条支槽在不同高度汇入。函数还加入了起伏的山脊、东北鞍部和西南封闭洼地。示例坐标是本地平面坐标，没有对应的实测地点。

| 位置（列，行；从 0 起） | 种子 2026 的地形特征 |
| --- | --- |
| (52, 0) → (58, 77) | 相邻行之间存在连续八邻域下降路径，终点位于南侧边界。 |
| (27, 55) | 洼地中心 145.27 米；以八邻域通到任一边界时，最低可能越过的最高点为 218.78 米，相差 73.51 米。 |
| (83, 19) | 鞍部约 320.05 米。东西两侧较高，南北方向降低。 |

生成器完全在本机运行。相同参数重建的默认文件 SHA-256 为 `3fcd4b8a702f661e511369362ea83a3061ffd1e6da377f0d4485b0ffa968e74c`。

```sh
node tools/generate-demo.mjs
node tools/generate-demo.mjs --preset valley --seed 17 --output valley.asc
node tools/generate-demo.mjs --cols 100 --rows 70 --seed 42 --stdout
node --test tests/grid.test.mjs
```

`basin` 预设加入封闭洼地，`valley` 省去这道造型。更改种子会改变地表纹理与主槽弯曲的位置；更改栅格尺寸会重新采样整个地形，非常粗的分辨率可能无法表现小地貌。`makeTerrain(options)` 还返回零起算的 `landmarks`，供交互示例定位；ASC 导出只包含格式标准的几何标头和格值。

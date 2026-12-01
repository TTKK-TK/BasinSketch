# 把 GeoTIFF 高程带进来，再带回 GIS

打开地形台的“导入 ASC / GeoTIFF”。选择单波段高程后，可以改地形、看下游路径，或将当前图层保存为 GeoTIFF。两期对比页和洼地库容页也能导入相同格式。[原创测试地形](../examples/terrace-utm.tif)

![GDAL 生成的 32 × 24 栅格在浏览器中运行的结果](geotiff.png)

示例地形由公式生成，使用 WGS 84 / UTM 33N（EPSG:32633）作为坐标读写测试。它有 32 列、24 行、10 米格距和 4 个无数据格。选中第 10 列、第 14 行，像元中心为 (500095, 4600105)，高程 126 m，填洼后 152 m。整幅图共有 29 格被填高，库容为 31,700 m³。

## 支持的 TIFF

| 项目 | 可读取的范围 |
| --- | --- |
| 文件与图层 | 经典 TIFF 42，小端或大端，单一图像目录、单波段灰度、左上起始。支持条带与填充到完整块大小的瓦片。 |
| 数值 | 8、16、32 位有符号或无符号整数，32、64 位 IEEE 浮点。先识别原始 NoData，再应用 GDAL 波段比例和偏移，最后按最近厘米保存。恰好半厘米时向远离零的方向取整。 |
| 压缩 | 无压缩或 Deflate（8 / 32946）。支持整数横向差分预测器 2；所有受支持的类型都可用预测器 1。 |
| 空值与单位 | GDAL_NODATA 可为有限数值；浮点波段可声明 `nan`。支持 GDAL 扁平 XML Item 的 scale、offset 和米制 unittype。未指定高程单位时，DEM 样本按米处理。 |
| 网格 | 正北向、正方形像元。接受一组 PixelScale 与单个 Tiepoint，或等效的二维 ModelTransformation。支持不在栅格零点的 Tiepoint。 |
| 投影 | EPSG:3857、WGS 84 UTM 北半球 32601–32660、南半球 32701–32760。保留受支持的 GeoKey 数值、引用文本和像元登记。可保留 EPSG:5703 或 5773 的垂直 CRS，垂直单位须为米。 |
| 文件边界 | TIFF ≤64 MiB、最多 256 个目录项。宽高各不超过 2,048，总数不超过 1,048,576 格。单个解码块至多 16 MiB，全部解码块（含瓦片边缘填充）至多 64 MiB。 |

经纬度、旋转/斜切、非方格、BigTIFF、多波段/预览目录、LZW、浮点预测器 3、自定义投影和未知基准会报错。需要处理这类地形时，可以在 GIS 中选用适合当地的米制投影，并明确决定重采样格距。通用 TIFF 图片还需要世界坐标变换才能作为 DEM 读取。

## 像元中心与来源

对于 PixelIsArea，(0, 0) 的 Tiepoint 落在左上格的西北角。对于 PixelIsPoint，它落在左上格的中心，求外框时要向西、向北各移半格。BasinSketch 将两种输入归一为同一个西南外角来计算下游坐标，写回文件时恢复原登记方式。[OGC GeoTIFF 标准](https://docs.ogc.org/is/19-008r4/19-008r4.html) · [GDAL 的 PixelIsPoint 处理](https://gdal.org/en/stable/development/rfc/rfc33_gtiff_pixelispoint.html)

普通 ASC 的 `xllcenter` 描述起算坐标的位置，单凭这个名称不能断定它是点采样。ASC 和无 CRS 的本地地形可以写出带格距、位置的 TIFF；程序不会猜测 EPSG 编号。没有明确水平单位时，地图比例尺显示“坐标单位”，库容显示“米 × 水平单位²”。

两期对比还会核对水平和垂直 EPSG、像元登记以及原有网格几何条件。投影文件不能和恰巧具有相同数字坐标的无 CRS 文件直接配对。没有 CRS 的两个本地文件需要由使用者确认它们来自同一坐标空间。

## 导出图层

| 图层 | 数值及 GeoTIFF 类型 |
| --- | --- |
| 原始、填洼后 | 米，Float64。保留输入的水平与受支持的垂直 CRS。 |
| 填深 | 米，Float64。水平 CRS 保留；深度是相对高度，不带绝对垂直基准。 |
| 汇入格数 | 包括本格的整数计数，Int32。 |
| 出口编号 | 按行从北向南、每行从西向东、从零起的终点格索引，Int32。 |

输出为小端、最多 32 行一条带、无压缩的经典 TIFF。高程层的空值为 −10,000,001 m，整数层为 −2,147,483,648。GDAL 可读取各高度层的波段单位 `m`。导出不会复制原文件统计量、时间戳、缩略图等，与已修改的像元保持一致。[GDAL GeoTIFF 驱动](https://gdal.org/en/stable/drivers/raster/gtiff.html)

```sh
node tools/basin.mjs examples/terrace-utm.tif --format json --cell 9,13
node tools/basin.mjs examples/terrace-utm.tif --format filled-tif --output filled.tif
node tools/basin.mjs examples/terrace-utm.tif --format basins-tif --output outlets.tif
```

`--output` 接受新的文件名；同名文件会保留。省略该参数时，CLI 将二进制 TIFF 写到标准输出。

## 独立读回

```sh
node --test tests/geotiff.test.mjs
python tools/geotiff-reference.py
python tools/geotiff-reference.py --example regenerated.tif
```

Python 测试需要本机 GDAL 的 `osgeo` 绑定，可用 `ReadRaster` 和 `WriteRaster` 直接核验。它分别写入 PixelIsArea 条带和 PixelIsPoint 大端压缩瓦片，确认二者的已知像元中心，随后用 GDAL 读回五种导出层的 CRS、值、NoData 和单位。还检查带符号浮点/整数、部分边缘瓦片、波段比例与偏移、未知基准以及已有文件保护。

给 `tools/browser-smoke.mjs` 设置环境变量 `BASINSKETCH_GEOTIFF_DIR`，浏览器会把五种下载和一份笔刷编辑后的 DEM 写到该目录。再运行 `python tools/geotiff-reference.py --browser-dir DIRECTORY`，可独立核对这六份实际下载；手工示例中 126 m 的选点抬升后应读为 128 m。

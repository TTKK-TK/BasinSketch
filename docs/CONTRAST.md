# 两次地形的排水变化

[双出口实验](https://ttkk-tk.github.io/BasinSketch/contrast/)的格中心距为 10 米，西侧出口与盆底之间有一道 12 米垭口。东侧垭口最初为 16 米。把它挖低到 8 米，所有 25 个盆底格的最低溢流面下降 4 米，它们的出口从旧图的左侧移到右侧。15 格的直接下游改变，同一格的直接下游与最终出口可以分别变化。

可以从终端重算相同的两份数据。输出的出口代号为 `行 × 列数 + 列`，CSV 的行列从 0 数起，网页从 1 数起。

```sh
node tools/contrast.mjs examples/saddle-west.asc examples/saddle-east.asc
node tools/contrast.mjs examples/saddle-west.asc examples/saddle-east.asc --format transfers
node tools/contrast.mjs examples/saddle-west.asc examples/saddle-east.asc --format classes > changes.asc
```

转移 CSV 唯一的数据行是 `0,3,10,3,25`。这个例子的原始高程和改变量都是设计已知的合成值。两道垭口等高时，平地上有多个同高解，计算沿内核约定的顺序选取流路。

## 读自己的地形

两份文件要先配准，行列、左下角和格距必须一致。ASCII 文件不包含坐标系，投影和水平单位需要由使用者核对。两期共同有效格才进入高程、填深、直接下游和出口差值。新增或失去覆盖的格子另行计数。如果新掩膜开出一个内部缺口，受影响的相邻格也可能从那里排出。

| ASC 值 | 格子的最高优先级变化 |
| ---: | --- |
| 0 | 地面、填深、直接下游和出口均相同 |
| 1 | 地面或填深改变，排水关系相同 |
| 2 | 直接下游改变，最终出口相同 |
| 3 | 最终出口改变 |
| 4 / 5 | 只在新图 / 旧图有数据 |
| 255 | 两期都无数据，是输出文件的 NoData 标记 |

只要有一格更换出口，转移表就列出旧、新终点及其共同格数。把所有行的格数相加等于 `changedOutlet`。分类图每格只显示一个类别，而 JSON 的各项计数可以重合。高程及填深的厘米差求和保留为整数；已知边长为米时，厘米和除以 100 再乘格面积得到立方米的地形量差。它不包含降雨、渗透或真实径流过程。

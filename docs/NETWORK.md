# Stream networks and longitudinal profiles

The extraction module consumes the C kernel's D8 receiver, contributing-cell count and terminal-outlet layers. A channel cell is any valid cell with **at least** the chosen upstream count. Accumulation includes the cell itself and strictly increases along every receiver edge, so a selected channel remains selected all the way to its outlet.

This threshold describes drainage area in the model. Raising it can remove headwater branches, lower the resulting orders, or leave only isolated outlet cells. The result does not establish which channels carry water in the field.

## Nodes and reaches

A source has zero **selected** inflows. A junction has at least two; an outlet has no receiver. A cell may be both a junction and an outlet, or both a source and an outlet. The last case is an isolated node and contributes no line geometry.

The order rule starts each source at one. At a confluence, take the largest incoming order. If that maximum occurs at least twice, increment it by one. For example, inputs of orders 2, 2 and 1 produce order 3; orders 2 and 1 produce order 2. Each order is calculated on the **thresholded** forest by an iterative topological traversal. [Strahler, 1957](https://doi.org/10.1029/TR038i006p00913)

Each reach runs from a source or junction to the next junction or outlet, following cell centres. A junction can be the final vertex of several incoming reaches and the first vertex of its outgoing reach. Every selected receiver edge belongs to exactly one reach. Reaches are ordered by their starting cell's row-major index; the reach order is its upstream node's outgoing order.

Horizontal and vertical steps have length `cellSize`; a diagonal step has length `cellSize × √2`. The module records model lengths in the grid's source coordinate units. Grid headings contain no coordinate reference system or guarantee of metre units.

## Module API

```js
import { extractNetwork, longitudinalProfile, networkCSV, profileCSV } from './web/network.mjs';
const net = extractNetwork(grid, analysis, 60);
const reaches = networkCSV(grid, net);
const profile = longitudinalProfile(grid, analysis, 55 * grid.cols + 27);
const exactRows = profileCSV(grid, profile);
```

`net.order` is a `Uint8Array` over all cells. Zero means inactive. `net.nodeFlags` combines the exported `SOURCE = 1`, `JUNCTION = 2` and `OUTLET = 4` bits. Counts include `activeCells`, `edgeCount`, `sourceCount`, `junctionCount`, `outletCount`, `isolatedCount`, `segmentCount`, `maxOrder`, `totalLength` and `contributingCells`.

`contributingCells` sums the full original upstream counts of **distinct selected outlets**. This includes hillslope cells upstream of the extracted lines. At threshold one it equals the valid raster-cell count. A reach's start and end upstream counts are original raster accumulation values at its endpoints. An end value at a junction already includes its other tributaries, so summing reach endpoint counts double-counts drainage area.

Reach geometry lives in packed typed arrays:

```js
const s = 0;
const { offsets, vertices } = net.segments;
const cells = vertices.subarray(offsets[s], offsets[s + 1]); // inclusive endpoints
const rank = net.segments.order[s];
const length = net.segments.length[s];
```

`segments` also contains `startUpstreamCells`, `endUpstreamCells` and `outlet` indexed by reach. Counting repeated endpoints, the vertex array has exactly `edgeCount + segmentCount` entries. An empty or outlet-only selection has zero reaches.

## GIS and profile export

- `networkWKT(grid, net)` emits one `MULTILINESTRING`, or `MULTILINESTRING EMPTY` when there are no edges. `networkCSV(grid, net)` emits one row per reach, its numeric attributes, and a quoted `LINESTRING` WKT field. In a GIS, import the CSV as delimited text and select `wkt` for geometry, then assign the **known source CRS**.
- `longitudinalProfile(grid, analysis, startIndex)` follows every receiver down to the terminal. It returns exact `indices`, cumulative `distance`, `elevationCM`, `filledCM`, `fillDepthCM`, and `upstreamCells` typed arrays; an outlet alone has one row and zero path length. Row zero is the north side of the grid. Cell centres account for the lower-left corner and half-cell offset.
- `profileDisplayIndices(profile, limit)` returns **positions in those arrays** for a bounded plot. It retains endpoints and chooses original-elevation minima and maxima within buckets. `profileCSV(grid, profile)` always exports every path cell, including the outlet, with source coordinates and cumulative distance.
- The convenience string writers accept up to 32 MiB of ASCII output. For larger exports, iterate `networkWKTChunks`, `networkCSVChunks` or `profileCSVChunks`; chunks stay within 65,536 characters. The stream threshold and geometry are unchanged by the chunked writer.

The extraction validates receivers, NoData values, terminal labels and conservation of direct inflows across the supplied grid, then performs linear passes without recursion. Storage is O(N) for up to 1,048,576 cells. A profile validates and visits only its own path.

On the bundled 110×78 terrain, threshold 60 yields 486 channel cells, 481 edges, 25 sources, 20 junctions, five outlets and 45 reaches. The highest order is four and the total length is approximately 14,106.423 source units. The five selected outlets drain 7,641 raster cells. From column 27, row 55, the exact profile contains 48 cells and ends at column 58, row 77.

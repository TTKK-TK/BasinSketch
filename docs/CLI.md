# Command-line terrain analysis

The CLI runs with Node.js 20 or later and the checked-in WebAssembly kernel. It recognizes ESRI ASCII and supported single-band GeoTIFF rasters by their bytes, including on stdin with `-`. Results go to standard output. Errors go to standard error and return status 2.

Use `node tools/basin.mjs examples/terrace-utm.tif --format filled-tif --output filled.tif` to write a new file. Other raster choices are `original-tif`, `depth-tif`, `accumulation-tif` and `basins-tif`. Omitting `--output` sends binary TIFF bytes to stdout. With a GeoTIFF input, JSON also reports the EPSG code if known, registration and normalized southwest corner. See the [GeoTIFF interchange notes](GEOTIFF.md).

```sh
node tools/basin.mjs examples/demo.asc
node tools/basin.mjs examples/demo.asc --format json --cell 27,55
node tools/basin.mjs examples/demo.asc --format network-wkt --stream-min 60 > streams.wkt
node tools/basin.mjs examples/demo.asc --format network-csv --stream-min 60 > reaches.csv
node tools/basin.mjs examples/demo.asc --format profile --cell 27,55 > profile.csv
```

## Formats

| `--format` | Output |
| --- | --- |
| `summary` | Human-readable terrain overview (default). |
| `json` | Grid dimensions and terrain statistics. Add `--cell col,row` for cell centre, original/filled height, depth, contributing cells, outlet and path length **in cells**, including the start and end. |
| `filled`, `depth` | Filled elevation or fill depth in metres, as an ASCII grid. |
| `accumulation`, `basins` | Upstream cell counts or terminal outlet indices, respectively, as integer ASCII grids. |
| `path` | Original downstream CSV with row, column, x, y, original/filled elevation in metres, and upstream cell count. Requires `--cell`. |
| `profile` | One row per downstream path cell. Includes exact cumulative distance in source grid units, elevations/depth in **centimetres**, cell coordinates and upstream count. Requires `--cell`. |
| `network-wkt` | A source-coordinate MULTILINESTRING. Isolated qualifying outlets have no line geometry. |
| `network-csv` | One row per reach, including Strahler order, input/output cell index, terminal outlet index, length, upstream cell counts and a quoted WKT LINESTRING. |
| `network-json` | Compact network statistics without vertex arrays; includes the threshold, node and reach counts, maximum order, total length and contributing cells. |

A cell selection uses zero-based **column,row**; row zero is north. An out-of-range or NoData selection fails explicitly. Flat indices use `row × cols + col`.

`--stream-min CELLS` applies to the three network formats and defaults to 1. A cell qualifies if its contributing count is at least that threshold. Increasing it can remove branches or leave an empty network; an above-maximum threshold produces `MULTILINESTRING EMPTY` or a CSV with just its header. See [the stream-network conventions](NETWORK.md) for how orders, junctions and source-coordinate lengths are calculated.

On the provided demo, `--format network-json --stream-min 60` reports 45 reaches, five outlets and order 4. The profile from `27,55` contains 48 data rows and ends at `58,77`.

## Pipes and direct use

```sh
node tools/generate-demo.mjs --stdout | node tools/basin.mjs - --format network-json --stream-min 60
```

The process writes reach and profile exports in chunks and honors output backpressure. JavaScript callers can consume the same chunks with `for await (const chunk of runChunks(argv))` from `tools/basin.mjs`. The existing `await run(argv)` convenience form returns the complete string and therefore allocates output-sized memory.

The text reader bounds raw input at 96 MiB; the ASCII parser also applies its character-count and grid limits. Source coordinates carry no CRS metadata. When importing WKT in a GIS, assign the actual source CRS separately. Prefer PowerShell 7 or another UTF-8 shell for text redirection on Windows.

## Depression storage exports

Use `--format depressions-csv` for the full inventory, `--format storage-csv --depression ID` for all stage–storage knots, or `--format stage-json --depression ID --stage-m ELEVATION` for a single water level. Water elevations are in metres. Geometry retains the native horizontal grid units. [Definitions, examples and expected demo results](STORAGE.md)

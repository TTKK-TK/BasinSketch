# Depression inventory and stage–storage

The bundled 110 × 78 valley has **5 depressions**, 415 cells with positive fill, and a total capacity of **6,992,531.25 m³**. The largest is inventory ID 5. Its floor is at 145.27 m, and its computed spill surface is at 218.78 m. [Open the explorer](https://ttkk-tk.github.io/BasinSketch/storage/)

![Original Valley 5 with its modeled egress, map footprint and stage–storage curve](storage-preview.png)

Click a filled cell or choose a depression from the list. The slider changes the absolute water elevation in 1 cm steps. The adjacent field accepts an exact centimetre elevation in metres. Toggle the chart between cumulative storage and inundated area. For an inventory with over 24 components, the list initially shows the largest 24; the number field and map still select any ID.

## What belongs to one depression

The input is the original integer-centimetre DEM and the existing C17 [Priority-Flood/D8 result](ALGORITHM.md). A component contains all eight-neighbor-connected cells with strictly positive fill depth. A diagonal contact joins two wet cells. A zero-depth saddle can separate components even when they have the same spill elevation. NoData and valid open-edge cells have no positive fill.

Adjacent wet cells must share the same minimax spill elevation. Otherwise the cell with the higher spill could reach the lower spill directly through their shared edge, at a level below its recorded spill. The inventory checks this invariant. IDs start at 1 and follow the first encountered cell in north-to-south, west-to-east order; changing the DEM can change those IDs.

| Field | Interpretation |
| --- | --- |
| Floor, footprint and maximum depth | Lowest original cell elevation, positive-fill cell count times cell area, and spill minus floor. Tied lowest cells use the first row-major index. |
| Rim contacts | Distinct adjacent **dry** cells at the spill elevation. A level rim can have many contacts. |
| Routed exits | Distinct dry cells actually reached by one receiver step from a wet member of this component. Several wet cells can lead to the same exit. |
| Representative spill | Follow the existing deterministic receivers from the chosen floor cell to the first dry cell. The map draws this particular path. The terminal index is the final outlet under that routing. |

The rim contact count describes geometry. The routed exit count depends on the kernel’s plateau tie rule. The representative path illustrates one supported route across a flat.

## Computing area and capacity

Treat each raster cell as a horizontal square with constant bottom elevation. Let S be its horizontal area, zᵢ a cell’s ground elevation in metres, and h the trial water elevation between floor and spill. For this one component:

```text
wet area A(h) = S × count(zᵢ < h)
storage  V(h) = S × Σ max(0, h − zᵢ)
```

Area jumps immediately above a surveyed floor. Volume is continuous and piecewise linear; its slope between successive floors equals the wet area. The curve CSV includes both the strictly wet count at each knot and the count immediately above it. The latter field is empty at the spill, where the modeled interval ends.

Each full-capacity sum is accumulated in integer centimetre-cells, exact within the supported grid and elevation limits. Converting horizontal units uses floating point. On an arbitrary ASC, area is **horizontal grid units²** and storage is **metres × horizontal grid units²**. Only the known 25 m demo is presented directly in m² and m³. A geographic degree grid needs an appropriate projected area calculation before interpreting physical volumes.

The intermediate stage sums every low part of the selected full-spill footprint. Those low parts may form separate pools below an internal saddle. The model supplies static geometric capacity at a common elevation; it contains no inlet location, timing, infiltration, outlet rating or hydrograph. Stage–storage data also appear as an input to routing models. [HEC reservoir concepts and equations](https://www.hec.usace.army.mil/confluence/hmsdocs/hmstrm/reservoir-modeling/reservoir-modeling-concepts-and-equations)

## Export and API

```sh
node tools/basin.mjs examples/demo.asc --format depressions-csv > depressions.csv
node tools/basin.mjs examples/demo.asc --format storage-csv --depression 5 > valley-5.csv
node tools/basin.mjs examples/demo.asc --format stage-json --depression 5 --stage-m 200
```

Each curve CSV contains every distinct original bottom elevation plus the spill. Grid indices are zero-based row-major indices. Exported spill X/Y are cell centers in the input coordinate system. The browser samples the **display** curve to 441 elevations on very large distinct-height sets and downscales very large map rasters. Numeric queries and exported rows use the full input.

`inventoryDepressions(grid, analysis)` returns packed typed columns, an ID per raster cell, and contiguous component members. `depressionInfo(inventory, id)` returns a single record. `spillPath(inventory, analysis.receiver, id)` returns the representative wet path plus its first dry cell. `storageCurve(grid, inventory, id)` sorts that component’s floors once. `stageAt(curve, hCm)` uses binary search for repeated level changes. The inventory scan is O(N), curve construction is O(k log k) for k member cells, and each scalar query is O(log u) for u distinct knots.

## Checks

A four-cell bowl with bottoms 0, 1, 1 and 3 m, spill 5 m, and 2 m cell width holds **60 m³** at spill. At 2 m, three cells are inundated over **12 m²** and store **16 m³**. Tests cover those values, diagonal connectivity, flat rim alternatives, dry/no-data outlets, 60 seeded grids with independent component and volume calculations, and agreement with the original demo summary.

Two 1,024 × 1,024 stress grids test different memory patterns. One has a connected 1,044,484-cell depression; the other holds 261,121 isolated single-cell depressions. In one Node 24 Windows x64 run, inventory construction took 202 ms and 84 ms respectively. For the connected case, generating 34 curve knots took 28 ms and 100,000 subsequent scalar queries took 16 ms. These timings exclude the C kernel and vary by machine and terrain. [Numerical tests](../tests/storage.test.mjs) · [Interactive browser tests](../tools/browser-smoke.mjs)

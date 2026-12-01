# Terrain computation and conventions

A grid cell contains an integer elevation in centimetres. Rows run from north to south and columns from west to east. Indices are zero-based: `index = row × width + column`. The direction model assumes square cells and uses eight-neighbor (D8) connectivity.

## Open drainage boundary

Every valid cell on the outer perimeter is an outlet. A valid cell touching NoData in any of the eight directions is also an outlet, even when that NoData cell is diagonally adjacent. These terminal cells drain immediately out of the modeled domain. They retain their original elevations and receive no further downstream index.

This matters for masks: an interior hole represents open drainage, so a cell at its edge may empty without first reaching the external perimeter. Every disconnected group of valid cells has access to a modeled outlet. One-row and one-column grids consist entirely of outlet cells.

## Fill depressions

For each valid cell, the filled height is the smallest possible maximum elevation on a D8 path to an outlet. The implementation seeds a min-heap with all outlets at their input elevations. When a cell is popped, every undiscovered valid neighbor is assigned the greater of its original height and the popped height. That neighbor also remembers the popped cell as its flood parent.

The heap orders cells by filled height, then row-major index. Since a later heap pop cannot offer a lower spill level, the first discovered path fixes the neighbor's filled height. Fill depth equals filled minus original elevation. This is an implementation of the Priority-Flood idea with a binary heap; it uses no epsilon adjustment to lift flats. [Barnes, Lehman & Mulla, 2014](https://doi.org/10.1016/j.cageo.2013.04.024)

## Select receivers and accumulate area

For a non-outlet cell, inspect its valid neighbors on the filled surface. Select the greatest **positive drop divided by travel distance**, where a side neighbor is one cell away and a diagonal neighbor is √2 cells away. Tied slopes select the smallest neighbor index. The steepest-neighbor drainage rule is based on D8 routing. [O'Callaghan & Mark, 1984](https://doi.org/10.1016/S0734-189X(84)80011-0)

If no neighbor is strictly lower, keep the flood parent. A downhill step goes to a cell popped at a lower height. A flat step goes to the parent that was popped before the current cell was inserted. Thus every downstream step goes earlier in the pop ordering, which rules out cycles without relying on floating-point slopes. Flat routing is one deterministic choice; equally level areas can admit other valid drainage paths.

Process cells in pop order to propagate each terminal outlet index. Initialize each valid cell's accumulation to one, then visit cells in reverse pop order and add each accumulation to its receiver. This counts the cell itself. Summing accumulation **at outlets only** returns the valid cell count; multiplying a cell count by the physical area of one grid cell gives a contributing area.

For example, let the centre of a 3×3 grid have height 10, its north neighbor 7 and its northwest neighbor 6. The north drop of 3 beats the diagonal drop of 4/√2. Lowering the northwest neighbor to 5 reverses that choice. Integer squared cross-products compare these slopes without using a square-root library.

## C and WebAssembly interface

```c
uint32_t basin_arena_bytes(uint32_t width, uint32_t height);
int32_t basin_compute(uint32_t width, uint32_t height, void *buffer, uint32_t arena_bytes);
```

Supply a writable allocation aligned for `int32_t` and at least four-byte aligned. If `N = width × height`, the required allocation is `32 × N` bytes. The core writes no heap allocations of its own. All values below are signed 32-bit integers in consecutive planes of length N:

| Plane | Contents | NoData value |
| ---: | --- | ---: |
| 0 | Original elevation in centimetres; provided by the caller and preserved | −2,147,483,648 |
| 1 | Filled elevation in centimetres | −2,147,483,648 |
| 2 | Fill depth in centimetres | −2,147,483,648 |
| 3 | Downstream receiver index; −1 means a valid terminal outlet | −2 |
| 4 | Contributing cells, including the cell itself | 0 |
| 5 | Terminal outlet index; each valid outlet labels itself | −2 |
| 6–7 | Temporary heap and pop order; contents are private | unspecified |

In WebAssembly, plane `k` starts at byte address `base + 4 * N * k`. After growing instance memory, recreate JavaScript typed-array views before reading or writing the planes. A successful call returns 0; codes 1, 2 and 3 identify invalid dimensions, an insufficient/misaligned/null arena, and an invalid elevation respectively. Input validation completes before any output writes.

Each dimension can be 1–2,048 cells and the product can be at most 1,048,576. Elevations can span −1,000,000,000 to +1,000,000,000 cm inclusive, or the NoData sentinel. Maximum fill depth (2,000,000,000) fits a signed 32-bit cell. The largest squared-drop comparison is at most 8×10¹⁸ and fits a signed 64-bit integer. Runtime is O(N log N) for the priority queue and O(N) for the routing and accumulation passes; workspace is O(N).

## Verification

The native C test program exercises a single-spill bowl, side/diagonal choices, integer extrema, level terrain, mask holes, disconnected regions, a single cell, all-NoData input, and invalid buffers. On 450 seeded small grids it checks every filled elevation against an independent repeated-relaxation reference. It traces every valid source to an outlet to check labels, accumulation and cycle freedom.

```sh
cc -std=c17 -O3 -Wall -Wextra -Werror core/basin.c tests/core_test.c -o core-test
./core-test
./core-test --bench
```

The benchmark performs a warm-up, then times five runs on the same original 512×512 terrain. Its terminal accumulation sum and deterministic label checksum are printed alongside the measured time. Hardware, compiler flags and terrain affect these measurements.

On one Windows x64 machine using Zig cc 0.14.1 with `-O3`, three benchmark invocations reported 92.6, 111.6 and 99.2 ms per run. Each produced an outlet sum of 262,144 and label checksum `e7f2fa187ca356cf`. The native test suite also passed with undefined-behavior checks enabled. On the bundled 110×78 demo, the same core compiled to WebAssembly found 415 raised cells, a maximum depth of 7,351 cm and 6,501 contributing cells at its largest outlet (column 58, row 77).

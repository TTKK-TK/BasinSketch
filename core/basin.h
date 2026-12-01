#ifndef BASIN_SKETCH_CORE_H
#define BASIN_SKETCH_CORE_H

#include <stdint.h>

#if defined(__cplusplus)
extern "C" {
#endif

#define BASIN_MAX_SIDE 2048u
#define BASIN_MAX_CELLS 1048576u
#define BASIN_MIN_ELEVATION (-1000000000)
#define BASIN_MAX_ELEVATION 1000000000
#define BASIN_NODATA INT32_MIN

enum basin_plane {
    BASIN_ELEVATION = 0, BASIN_FILLED = 1, BASIN_DEPTH = 2,
    BASIN_RECEIVER = 3, BASIN_ACCUMULATION = 4, BASIN_LABEL = 5,
    BASIN_HEAP = 6, BASIN_ORDER = 7, BASIN_PLANES = 8
};

enum basin_status {
    BASIN_OK = 0, BASIN_EGRID = 1, BASIN_EARENA = 2, BASIN_EELEV = 3
};

enum basin_link { BASIN_OUTLET = -1, BASIN_INVALID = -2 };

/* Returns zero for unsupported dimensions. Eight consecutive planes each contain
 * width*height int32_t entries in north-to-south row-major order. Plane 0 is input. */
uint32_t basin_arena_bytes(uint32_t width, uint32_t height);

/* The arena must be writable and aligned for int32_t (at least four bytes).
 * Returns a basin_status. Validation errors leave its contents unchanged. */
int32_t basin_compute(uint32_t width, uint32_t height, void *buffer, uint32_t arena_bytes);

#if defined(__cplusplus)
}
#endif
#endif

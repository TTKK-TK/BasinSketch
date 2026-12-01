#include "basin.h"

static const int8_t dx[8] = {-1, 0, 1, -1, 1, -1, 0, 1};
static const int8_t dy[8] = {-1,-1,-1,  0, 0,  1, 1, 1};

uint32_t basin_arena_bytes(uint32_t width, uint32_t height) {
    if (width == 0 || height == 0 || width > BASIN_MAX_SIDE || height > BASIN_MAX_SIDE)
        return 0;
    const uint32_t cells = width * height;
    if (cells > BASIN_MAX_CELLS) return 0;
    return (uint32_t)(cells * BASIN_PLANES * sizeof(int32_t));
}

/* A lower filled elevation wins. Equal elevations use the smaller cell index. */
static int earlier(int32_t a, int32_t b, const int32_t *filled) {
    return filled[a] < filled[b] || (filled[a] == filled[b] && a < b);
}

static void sift_down(int32_t *heap, uint32_t count, uint32_t at, const int32_t *filled) {
    const int32_t value = heap[at];
    uint32_t child;
    while ((child = at * 2 + 1) < count) {
        if (child + 1 < count && earlier(heap[child + 1], heap[child], filled)) child++;
        if (!earlier(heap[child], value, filled)) break;
        heap[at] = heap[child];
        at = child;
    }
    heap[at] = value;
}

static void push(int32_t *heap, uint32_t *count, int32_t cell, const int32_t *filled) {
    uint32_t at = (*count)++;
    while (at > 0) {
        const uint32_t parent = (at - 1) / 2;
        if (!earlier(cell, heap[parent], filled)) break;
        heap[at] = heap[parent];
        at = parent;
    }
    heap[at] = cell;
}

static int32_t pop(int32_t *heap, uint32_t *count, const int32_t *filled) {
    const int32_t first = heap[0];
    (*count)--;
    if (*count) {
        heap[0] = heap[*count];
        sift_down(heap, *count, 0, filled);
    }
    return first;
}

static int32_t neighbor(int32_t x, int32_t y, int32_t w, int32_t h, int d) {
    const int32_t nx = x + dx[d], ny = y + dy[d];
    return nx < 0 || ny < 0 || nx >= w || ny >= h ? -1 : ny * w + nx;
}

static int is_outlet(int32_t x, int32_t y, int32_t w, int32_t h, const int32_t *z) {
    if (x == 0 || y == 0 || x == w - 1 || y == h - 1) return 1;
    for (int d = 0; d < 8; d++) {
        if (z[(y + dy[d]) * w + x + dx[d]] == BASIN_NODATA) return 1;
    }
    return 0;
}

/* On a filled flat with no lower neighbor, keep the already-popped flood parent.
 * Drop/sqrt(step2) is compared by squared integer cross-products; no libm needed. */
static int32_t route(int32_t cell, int32_t w, int32_t h, const int32_t *filled, int32_t parent) {
    const int32_t x = cell % w, y = cell / w;
    int32_t best = -1;
    int64_t best_drop2 = 0;
    int best_step2 = 1;
    for (int d = 0; d < 8; d++) {
        const int32_t next = neighbor(x, y, w, h, d);
        if (next < 0 || filled[next] == BASIN_NODATA || filled[next] >= filled[cell]) continue;
        const int64_t drop = (int64_t)filled[cell] - filled[next];
        const int64_t drop2 = drop * drop;
        const int step2 = dx[d] != 0 && dy[d] != 0 ? 2 : 1;
        const int64_t left = drop2 * best_step2, right = best_drop2 * step2;
        if (left > right || (left == right && next < best)) {
            best = next;
            best_drop2 = drop2;
            best_step2 = step2;
        }
    }
    return best >= 0 ? best : parent;
}

int32_t basin_compute(uint32_t width, uint32_t height, void *buffer, uint32_t arena_bytes) {
    const uint32_t required = basin_arena_bytes(width, height);
    if (!required) return BASIN_EGRID;
    if (!buffer || (uintptr_t)buffer % 4u != 0 || (uintptr_t)buffer % _Alignof(int32_t) != 0 || arena_bytes < required)
        return BASIN_EARENA;
    int32_t *arena = buffer;
    const int32_t w = (int32_t)width, h = (int32_t)height, n = w * h;
    const int32_t *z = arena;
    int32_t *filled = arena + BASIN_FILLED * n, *depth = arena + BASIN_DEPTH * n;
    int32_t *receiver = arena + BASIN_RECEIVER * n, *acc = arena + BASIN_ACCUMULATION * n;
    int32_t *label = arena + BASIN_LABEL * n, *heap = arena + BASIN_HEAP * n, *order = arena + BASIN_ORDER * n;
    for (int32_t i = 0; i < n; i++) {
        if (z[i] != BASIN_NODATA && (z[i] < BASIN_MIN_ELEVATION || z[i] > BASIN_MAX_ELEVATION))
            return BASIN_EELEV;
    }
    uint32_t heap_size = 0, visited = 0;
    for (int32_t i = 0; i < n; i++) {
        filled[i] = depth[i] = BASIN_NODATA;
        receiver[i] = label[i] = BASIN_INVALID;
        acc[i] = 0;
        if (z[i] != BASIN_NODATA && is_outlet(i % w, i / w, w, h, z)) {
            filled[i] = z[i];
            receiver[i] = BASIN_OUTLET;
            heap[heap_size++] = i;
        }
    }
    for (uint32_t i = heap_size / 2; i > 0; i--) sift_down(heap, heap_size, i - 1, filled);
    while (heap_size) {
        const int32_t cell = pop(heap, &heap_size, filled);
        const int32_t x = cell % w, y = cell / w;
        order[visited++] = cell;
        for (int d = 0; d < 8; d++) {
            const int32_t next = neighbor(x, y, w, h, d);
            if (next < 0 || z[next] == BASIN_NODATA || filled[next] != BASIN_NODATA) continue;
            filled[next] = z[next] < filled[cell] ? filled[cell] : z[next];
            receiver[next] = cell;
            push(heap, &heap_size, next, filled);
        }
    }
    // Every downhill receiver was popped at a lower elevation; a flat parent
    // was popped before its child was inserted. Pop order is topological.
    for (uint32_t k = 0; k < visited; k++) {
        const int32_t cell = order[k];
        if (receiver[cell] != BASIN_OUTLET)
            receiver[cell] = route(cell, w, h, filled, receiver[cell]);
        label[cell] = receiver[cell] == BASIN_OUTLET ? cell : label[receiver[cell]];
        depth[cell] = filled[cell] - z[cell];
        acc[cell] = 1;
    }
    for (uint32_t k = visited; k > 0; k--) {
        const int32_t cell = order[k - 1], next = receiver[cell];
        if (next >= 0) acc[next] += acc[cell];
    }
    return BASIN_OK;
}

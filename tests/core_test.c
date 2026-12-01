#include "../core/basin.h"
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define CHECK(expr) do { if (!(expr)) { \
    fprintf(stderr, "%s:%d: failed: %s\n", __FILE__, __LINE__, #expr); exit(1); \
} } while (0)

static int32_t *new_arena(uint32_t width, uint32_t height) {
    const uint32_t bytes = basin_arena_bytes(width, height);
    CHECK(bytes != 0);
    int32_t *a = malloc(bytes);
    CHECK(a != NULL);
    return a;
}

static void calculate(int32_t *a, uint32_t w, uint32_t h) {
    CHECK(basin_compute(w, h, a, basin_arena_bytes(w, h)) == BASIN_OK);
}

static int touches_outside(const int32_t *z, int w, int h, int i) {
    const int x = i % w, y = i / w;
    for (int ny = y - 1; ny <= y + 1; ny++) {
        for (int nx = x - 1; nx <= x + 1; nx++) {
            if (nx < 0 || ny < 0 || nx >= w || ny >= h || z[ny * w + nx] == BASIN_NODATA) return 1;
        }
    }
    return 0;
}

/* Independent minimax relaxation on small grids. Starts with only outlet
 * heights and repeatedly relaxes paths; uses neither a heap nor flood parents. */
static void reference_fill(const int32_t *z, int w, int h, int64_t *spill) {
    const int n = w * h;
    for (int i = 0; i < n; i++)
        spill[i] = z[i] != BASIN_NODATA && touches_outside(z, w, h, i) ? z[i] : INT64_MAX;
    for (int pass = 0; pass <= n; pass++) {
        int changed = 0;
        for (int i = 0; i < n; i++) {
            if (z[i] == BASIN_NODATA) continue;
            const int x = i % w, y = i / w;
            for (int ny = y - 1; ny <= y + 1; ny++) {
                for (int nx = x - 1; nx <= x + 1; nx++) {
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                    const int j = ny * w + nx;
                    const int64_t candidate = spill[j] > z[i] ? spill[j] : z[i];
                    if (candidate < spill[i]) { spill[i] = candidate; changed = 1; }
                }
            }
        }
        if (!changed) return;
    }
    CHECK(!"reference relaxation failed to converge");
}

static void verify_small(const int32_t *a, int w, int h) {
    const int n = w * h;
    const int32_t *f = a + BASIN_FILLED * n, *d = a + BASIN_DEPTH * n;
    const int32_t *r = a + BASIN_RECEIVER * n, *acc = a + BASIN_ACCUMULATION * n, *out = a + BASIN_LABEL * n;
    int64_t *spill = malloc((size_t)n * sizeof(*spill));
    int32_t *counts = calloc((size_t)n, sizeof(*counts));
    CHECK(spill && counts);
    reference_fill(a, w, h, spill);
    int valid = 0, exits = 0;
    for (int i = 0; i < n; i++) {
        if (a[i] == BASIN_NODATA) {
            CHECK(f[i] == BASIN_NODATA && d[i] == BASIN_NODATA);
            CHECK(r[i] == BASIN_INVALID && out[i] == BASIN_INVALID && acc[i] == 0);
            continue;
        }
        valid++;
        CHECK(f[i] == spill[i] && d[i] == spill[i] - a[i]);
        const int x = i % w, y = i / w;
        if (touches_outside(a, w, h, i)) {
            CHECK(r[i] == BASIN_OUTLET && out[i] == i && d[i] == 0);
            exits += acc[i];
        } else {
            int best = -1;
            double max_slope = 0.0;
            for (int ny = y - 1; ny <= y + 1; ny++) {
                for (int nx = x - 1; nx <= x + 1; nx++) {
                    const int j = ny * w + nx;
                    if (j == i || a[j] == BASIN_NODATA || spill[j] >= spill[i]) continue;
                    const double length = (nx != x && ny != y) ? 1.4142135623730951 : 1.0;
                    const double slope = (double)(spill[i] - spill[j]) / length;
                    if (slope > max_slope) { max_slope = slope; best = j; }
                }
            }
            CHECK(r[i] >= 0 && r[i] < n && r[i] != i);
            CHECK(abs(r[i] % w - x) <= 1 && abs(r[i] / w - y) <= 1);
            CHECK(a[r[i]] != BASIN_NODATA && f[r[i]] <= f[i]);
            if (best >= 0) CHECK(r[i] == best);
        }
        // Each source contributes to each visited cell. A cycle would exceed n hops.
        int j = i, hops = 0;
        for (;;) {
            CHECK(j >= 0 && j < n && ++hops <= n);
            counts[j]++;
            if (r[j] == BASIN_OUTLET) break;
            j = r[j];
        }
        CHECK(out[i] == j);
    }
    CHECK(exits == valid);
    for (int i = 0; i < n; i++) CHECK(counts[i] == acc[i]);
    free(counts); free(spill);
}

static void bowl(void) {
    const int32_t z[] = {
        9,9,5,9,9, 9,1,1,1,9, 9,1,-3,1,9, 9,1,1,1,9, 9,9,9,9,9
    };
    int32_t *a = new_arena(5,5);
    memcpy(a, z, sizeof(z)); calculate(a,5,5);
    CHECK(memcmp(a,z,sizeof(z)) == 0);
    CHECK(a[BASIN_FILLED*25+12] == 5 && a[BASIN_DEPTH*25+12] == 8);
    CHECK(a[BASIN_LABEL*25+12] == 2 && a[BASIN_ACCUMULATION*25+2] == 10);
    verify_small(a,5,5); free(a);
}

static void slopes(void) {
    int32_t *a = new_arena(3,3);
    for (int i = 0; i < 9; i++) a[i] = 10;
    a[0] = 6; a[1] = a[3] = 7;
    calculate(a,3,3); CHECK(a[BASIN_RECEIVER*9+4] == 1);
    a[0] = 5; calculate(a,3,3); CHECK(a[BASIN_RECEIVER*9+4] == 0);
    for (int i = 0; i < 9; i++) a[i] = BASIN_MAX_ELEVATION;
    a[0] = BASIN_MIN_ELEVATION; a[1] = -500000000;
    calculate(a,3,3); CHECK(a[BASIN_RECEIVER*9+4] == 1); verify_small(a,3,3);
    for (int i = 0; i < 9; i++) a[i] = BASIN_MAX_ELEVATION;
    a[4] = BASIN_MIN_ELEVATION; calculate(a,3,3); CHECK(a[BASIN_DEPTH*9+4] == 2000000000);
    free(a);
}

static void masks_flats_single(void) {
    int32_t *a = new_arena(7,7);
    for (int i = 0; i < 49; i++) a[i] = 20;
    calculate(a,7,7); verify_small(a,7,7);
    int32_t saved[49*5];
    memcpy(saved,a+49,sizeof(saved));
    calculate(a,7,7); CHECK(memcmp(saved,a+49,sizeof(saved)) == 0);
    for (int i = 0; i < 49; i++) a[i] = (i % 7 == 3) ? BASIN_NODATA : (i % 5 - 4);
    calculate(a,7,7); verify_small(a,7,7);
    // One hole makes its diagonal neighbors outlets, not just its four face neighbors.
    for (int i = 0; i < 49; i++) a[i] = 10;
    a[24] = BASIN_NODATA; a[16] = -12;
    calculate(a,7,7); CHECK(a[BASIN_RECEIVER*49+16] == BASIN_OUTLET); CHECK(a[BASIN_DEPTH*49+16] == 0);
    verify_small(a,7,7);
    for (int i = 0; i < 49; i++) a[i] = BASIN_NODATA;
    calculate(a,7,7); verify_small(a,7,7); free(a);
    a = new_arena(1,1);
    a[0] = -12; calculate(a,1,1); verify_small(a,1,1); CHECK(a[BASIN_ACCUMULATION] == 1);
    a[0] = BASIN_NODATA; calculate(a,1,1); verify_small(a,1,1); free(a);
}

static uint32_t state = 0x5f17a912u;
static uint32_t random32(void) {
    state ^= state << 13; state ^= state >> 17; state ^= state << 5; return state;
}

static void random_reference(void) {
    for (int trial = 0; trial < 450; trial++) {
        const int w = 1 + (int)(random32()%11), h = 1 + (int)(random32()%11);
        int32_t *a = new_arena((uint32_t)w,(uint32_t)h);
        for (int i = 0; i < w*h; i++) {
            a[i] = trial%4 == 0 ? 0 : (int32_t)(random32()%13) - 6;
            if (trial%3 != 0 && random32()%11 == 0) a[i] = BASIN_NODATA;
        }
        calculate(a,(uint32_t)w,(uint32_t)h);
        verify_small(a,w,h); free(a);
    }
}

static void validation(void) {
    CHECK(basin_arena_bytes(0,2) == 0 && basin_arena_bytes(UINT32_MAX,1) == 0);
    CHECK(basin_arena_bytes(2048,513) == 0 && basin_arena_bytes(1024,1024) == 33554432u);
    CHECK(basin_compute(2049,1,NULL,0) == BASIN_EGRID);
    CHECK(basin_compute(4,4,NULL,512) == BASIN_EARENA);
    unsigned char *misaligned = malloc(513);
    CHECK(misaligned);
    CHECK(basin_compute(4,4,misaligned + 1,512) == BASIN_EARENA); free(misaligned);
    int32_t a[16 * BASIN_PLANES], before[16 * BASIN_PLANES];
    for (int i = 0; i < 16*BASIN_PLANES; i++) a[i] = (int32_t)i;
    a[15] = BASIN_MAX_ELEVATION + 1;
    memcpy(before,a,sizeof(a));
    CHECK(basin_compute(4,4,a,sizeof(a)-1) == BASIN_EARENA);
    CHECK(basin_compute(4,4,a,sizeof(a)) == BASIN_EELEV);
    CHECK(memcmp(a,before,sizeof(a)) == 0);
    a[15] = BASIN_MIN_ELEVATION - 1; CHECK(basin_compute(4,4,a,sizeof(a)) == BASIN_EELEV);
}

static void benchmark(void) {
    const int w = 512, h = 512, n = w*h, repeats = 5;
    int32_t *a = new_arena(w,h);
    state = 0x97a3b1cdu;
    for (int i = 0; i < n; i++) a[i] = (int32_t)(random32()%4096u) + (i/w)/2;
    calculate(a,w,h); // warm-up
    const clock_t begin = clock();
    for (int r = 0; r < repeats; r++) calculate(a,w,h);
    const clock_t finish = clock();
    uint64_t checksum = 1469598103934665603ull;
    int outlet_sum = 0;
    for (int i = 0; i < n; i++) {
        if (a[BASIN_RECEIVER*n+i] == BASIN_OUTLET) outlet_sum += a[BASIN_ACCUMULATION*n+i];
        checksum = (checksum ^ (uint32_t)a[BASIN_LABEL*n+i]) * 1099511628211ull;
    }
    CHECK(outlet_sum == n);
    printf("512 x 512, %d timed runs, %.3f ms/run (C clock), outlet cell sum %d, label checksum %" PRIx64 "\n",
           repeats, 1000.0 * (double)(finish - begin) / CLOCKS_PER_SEC / repeats, outlet_sum, checksum);
    free(a);
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1],"--bench") == 0) { benchmark(); return 0; }
    validation(); bowl(); slopes(); masks_flats_single(); random_reference();
    puts("PASS bowl, D8 slopes, flats, holes, disconnected, single cell, validation, 450 independent reference grids");
    return 0;
}

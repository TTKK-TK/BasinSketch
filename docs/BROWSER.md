# Browser checks

Run the site in headless Chromium with a private browser context and a local HTTP server. The test opens the real page, executes the bundled WebAssembly module in a worker, presses the controls and reads the browser’s downloaded files.

```sh
npm install --no-save --package-lock=false playwright@1.57.0
npx playwright install chromium
node tools/browser-smoke.mjs
node --test tests/editor.test.mjs
```

On a minimal Linux runner, use `npx playwright install --with-deps chromium` to install the system libraries too. By default the test starts its own server on an available loopback port and closes it afterward.

| Optional environment variable | Value |
| --- | --- |
| `BASINSKETCH_TEST_URL` | An already running site, including a deployment subpath if present. |
| `BASINSKETCH_SCREENSHOT_DIR` | Directory to receive the actual browser captures `preview.png`, `relief.png` and `mobile.png`. Reusing a directory overwrites the captures with these names. |
| `PLAYWRIGHT_MODULE` | Module name or absolute path to an installed Playwright package. |
| `BROWSER_BIN` | Path to a compatible Chromium executable. |

## What the test checks

| Interaction | Observation |
| --- | --- |
| Open the demo and inspect its southern outlet | The grid contains 8,580 valid cells. Water from 6,501 cells drains to column 59, row 78 in the inspector. The deepest depression fills by 73.51 m. |
| Click every layer, toggle the stream overlay and rotate the relief | Five distinct two-dimensional images appear. Removing the streams changes the canvas. Rotation and vertical exaggeration each change the relief image. Pixel comparisons use successive frames from the same browser. |
| Import a five-by-five raster with a NoData corner | The central cell starts at 1 m and spills at 10 m. The inspector shows a depth of 9 m. Selecting the NoData corner clears elevation values and disables the path download. |
| Raise the centre by 2 m, undo, redo and lower it with the keyboard | Its fill depth falls to 7 m. The exported original raster has exactly one changed cell. Undo restores every original value. |
| Download five ASC layers, a longitudinal profile, a segment table and WKT | The raster dimensions, corner registration, sink elevation, fill depth, missing cell and outlet ID survive export. The path CSV starts at projected coordinates (125, 225) and finishes at the labelled outlet. A sufficiently high stream threshold yields `MULTILINESTRING EMPTY`. |
| Import malformed text and then an all-NoData raster | A parse error leaves the previous valid grid available to inspect and download. The all-NoData grid reports zero valid cells. Restoring the demo resets edit history. |
| Use touch at viewport widths of 390 and 320 CSS pixels | A tap selects the correct outlet. The 3D canvas draws in both sizes. A 204-character imported filename wraps inside the narrow layout. |

The test records HTTP requests observed by the browser context and checks that each is a same-origin GET. Mobile checks use Chromium’s touch and viewport emulation. The screenshot committed as `docs/preview.png` shows the default 1360 × 960 desktop viewport.

The separate editor tests cover clipped brushes, missing cells, positive and negative rounding, elevation limits, redo after an alternative edit and the 128-action undo history.

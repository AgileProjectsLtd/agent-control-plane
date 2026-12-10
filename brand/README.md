# Brand assets

The SVG files here are the single source for every logo, icon and favicon. `node brand/render.mjs` generates the PNG
and ICO files and copies them to `apps/console/public/`; `tests/docs/brand.test.ts` fails if the copies drift.

| File | Use |
|---|---|
| `logo-mark.svg` / `logo-mark-dark.svg` | Mark on light / dark backgrounds |
| `logo-horizontal.svg` / `logo-horizontal-dark.svg` | Mark with the "Agent Control Plane" wordmark |
| `favicon.svg` | Simplified mark for 16–48 px |
| `favicon.ico`, `png/*` | Generated favicons, app icons and the 1280×640 social preview |
| `palette.json` | Colour palette |

Keep clear space of at least the height of the control node around the mark. Do not recolour, rotate, stretch or add
effects. © 2026 Agile Projects Limited; see [names and logo](../.github/CONTRIBUTING.md#names-and-logo).

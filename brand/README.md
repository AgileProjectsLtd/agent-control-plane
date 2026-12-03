# Brand assets

SVG files in this directory are the **single source** for every logo, icon and favicon. PNG and ICO files are generated
from them with `node brand/render.mjs` (uses the Playwright Chromium already required by the end-to-end tests) and
copied to `apps/console/public/`. A test (`tests/docs/brand.test.ts`) fails if the console copies drift from the sources.

| File | Use |
|---|---|
| `logo-mark.svg` / `logo-mark-dark.svg` | Full mark (control node, three agents, three stacked plates) on light / dark backgrounds |
| `logo-horizontal.svg` / `logo-horizontal-dark.svg` | Mark with the "Agent Control Plane" wordmark (README, headers) |
| `favicon.svg` | Simplified mark for 16–48 px (no agent circles, heavier strokes) |
| `favicon.ico`, `png/*` | Generated: 16/32/48 favicons, 180 apple-touch, 192/512 web-app icons, 1024 mark, 1280×640 social preview |
| `palette.json`, `tokens.css` | Colour palette and CSS custom properties |

## Mark
Three identical flat plates (navy base, slate estate, teal control plane), each with a navy edge on its underside and a
narrow gap to the plate below; above them a navy control node connected to three agents. Keep clear space of at least
the height of the control node around the mark. Do not recolour, rotate, stretch or add effects.

## Palette

| Token | Light | Dark | Use |
|---|---|---|---|
| Navy (logo) | `#072b45` | `#dbe7f0` | Logo ink, headings and body text (light) |
| Teal (logo) | `#0fada6` | `#2fd3cb` | Logo plane, highlights, charts — **not for text on light backgrounds** (2.8:1) |
| Slate (logo) | `#5a89a7` | `#8fb5cf` | Logo layer, secondary charts — graphics only on light backgrounds (3.8:1) |
| Primary (trust blue) | `#1b5a85` | `#6cb4e4` | Buttons, links, focus (7.4:1 / 8.0:1) |
| Accent text | `#0a7c77` | `#2fd3cb` | Teal-coloured text when needed (5.1:1 / 9.7:1) |
| Background / surface | `#f5f8fa` / `#ffffff` | `#061826` / `#0c2436` | Page and card backgrounds |
| Muted text | `#4a5d6b` | `#9fb3c3` | Secondary text (6.8:1 / 8.3:1) |

Status colours (success, warning, danger) are semantic and independent of the brand palette.

## Provenance
The mark was designed by the project owner (supplied as a raster image) and redrawn as vector artwork for this
repository. © 2026 Agile Projects Limited. See [names and logo](../.github/CONTRIBUTING.md#names-and-logo).

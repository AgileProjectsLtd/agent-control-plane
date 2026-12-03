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
Three identical flat plates (ink base, cobalt estate, sky control plane), each with an ink edge on its underside and a
narrow gap to the plate below; above them an ink control node connected to three agents. Keep clear space of at least
the height of the control node around the mark. Do not recolour, rotate, stretch or add effects.

## Palette

| Token | Light | Dark | Use |
|---|---|---|---|
| Ink (logo) | `#0b1538` | `#e8edff` | Logo ink, headings and body text (light) |
| Cobalt (logo) | `#2459f5` | `#4b7bff` | Logo estate plate; the primary colour for buttons, links and focus on light (5.5:1) |
| Sky (logo) | `#3ec5ff` | `#3ec5ff` | Logo control plane, highlights — **not for text or essential graphics on light backgrounds** (2.0:1) |
| Primary | `#2459f5` | `#7da7ff` | Buttons, links, focus (5.5:1 / 8.3:1) |
| Accent text | `#0a66c2` | `#3ec5ff` | Sky-coloured text when needed (5.7:1 / 9.9:1) |
| Background / surface | `#f5f7fd` / `#ffffff` | `#050a1f` / `#0b1330` | Page and card backgrounds |
| Muted text | `#47547a` | `#a3afd6` | Secondary text (7.5:1 / 9.0:1) |
| Violet / amber (accents) | `#7c5cff` / `#ffb224` | `#a793ff` / `#ffb224` | Supporting colours for gradients, charts and highlights; never the main colour of a surface |

Charts on light backgrounds use `#0e90d8` in place of sky so that marks keep at least 3:1 contrast.

Status colours (success, warning, danger) are semantic and independent of the brand palette.

## Provenance
The mark was designed by the project owner (supplied as a raster image) and redrawn as vector artwork for this
repository. © 2026 Agile Projects Limited. See [names and logo](../.github/CONTRIBUTING.md#names-and-logo).

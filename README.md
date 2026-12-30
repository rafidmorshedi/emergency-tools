# Emergency tools

**Open the apps:** https://rafidmorshedi.github.io/emergency-tools/

Small static web apps for emergency planning, training and study. They have no server and no build step.

This repository is only for the static apps. The larger platform, Emergency Mapper, has its own repository. Do not import code from one into the other. If they must exchange data, use exported files such as GeoJSON.

> **Not for operational use.** These tools do not give warnings, dispatch resources or approve sites. In an emergency, use the information from your emergency service.

| Tool | Folder | Status |
|---|---|---|
| Fire tower placement (module M05) | `fire-tower/` | Version 0.1 |

## Run

```
npm start          # then open http://localhost:8000
npm test           # calculation tests (Node 22)
python3 tests/browser.py   # browser test (needs Playwright, NumPy and Rasterio)
```

To publish, turn on GitHub Pages for the `main` branch and the root folder.

## Structure

- `shared/`: terrain tiles, line of sight, coverage. A new tool can use the same code.
- `fire-tower/`: one folder for each tool.
- `tests/source-check.html`: a page that tests if a browser can read the data sources.
- `vendor/`: Leaflet (BSD-2-Clause), the Overpass font (OFL-1.1) and geotiff.js (MIT).

## Fire tower placement: method

1. Load Terrarium height tiles for the area. If one tile is missing, stop.
2. Find the land. A separate patch that does not reach 5 m, and is less than 5% of the land, is water. This removes false waves near cliffs.
3. If the user selects it, load the tree height map and add it to the ground height.
4. Find high points that are spread across the land.
5. Calculate the visible land from each point. Include Earth curvature and refraction (k = 0.13).
6. Select sites with a greedy search and single exchanges, from more than one start point.
7. Calculate an upper limit for the sites tested. No other choice from the same sites can exceed it.

### Test results on practice terrain

- Line of sight agrees with a separate slow method for 99.8% of 65,085 cells.
- For three towers, the choice was equal to the exact best result in six test areas.

These tests use invented terrain. Nobody has compared the results with real towers.

### Assumptions and limits

- The default values (30 m tower, 50 m smoke, 20 km view) are examples, not agency standards.
- The tree height map is off by default. Without it, one tree height applies to all land, and the default of 0 m is optimistic in a forest.
- The tree map shows average heights in each terrain cell. If the terrain heights already include the tops of trees, some trees count two times.
- The app does not include haze, light, roads, land ownership, power, buildings or cost.
- Only land inside the area counts. Land at or below sea level counts as water.

## Data

- **Terrain:** [Terrain Tiles](https://registry.opendata.aws/terrain-tiles) (Mapzen, AWS Open Data). See the [required attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- **Tree heights:** [Canopy Height Maps, version 2](https://registry.opendata.aws/dataforgood-fb-forestsv2/) (Meta and World Resources Institute, CC BY 4.0). The original server does not permit direct browser access, so the app uses the [copy on Source Cooperative](https://source.coop/tge-labs/meta-chm-v2).
- **Base map:** OpenStreetMap standard tiles, for normal interactive use only. If the site gets much traffic, use a different tile provider. See the [tile policy](https://operations.osmfoundation.org/policies/tiles/).

## Licence

MIT. No warranty.

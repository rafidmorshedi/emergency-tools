# Emergency tools

**Open the apps:** https://rafidmorshedi.github.io/emergency-tools/

Small static web apps for emergency planning, training and study. They have no server and no build step.

This repository is only for the static apps. The larger platform, Emergency Mapper, has its own repository. Do not import code from one into the other. If they must exchange data, use exported files such as GeoJSON.

> **Not for operational use.** These tools do not give warnings, dispatch resources or approve sites. In an emergency, use the information from your emergency service.

| Tool | Folder | Status |
|---|---|---|
| Fire tower placement (module M05) | `fire-tower/` | Version 0.1 |
| Road isolation and recovery (modules M10 and M15) | `road-isolation/` | Version 0.3 |
| Search area planner (module M12) | `search-planner/` | Version 0.1 |

## Run

```
npm start          # then open http://localhost:8000
npm test           # calculation tests (Node 22)
python3 tests/browser.py        # fire tower page (needs Playwright, NumPy and Rasterio)
python3 tests/browser_roads.py  # road page (needs Playwright, pyshp and pyarrow)
python3 tests/browser_search.py # search page (needs Playwright and pyarrow)
```

To publish, turn on GitHub Pages for the `main` branch and the root folder.

## Index of the worldwide data

`index/overture.json` lists the Overture Maps files and their locations. The workflow "Overture index" makes it from the public store. Overture deletes each release after approximately 60 days, so the workflow runs automatically on day 25 of each month. You can also start it by hand (Actions > Overture index > Run workflow). If the index is older than 50 days, the apps use the Overture catalogue.

## Structure

- `shared/`: terrain tiles, line of sight, coverage, road network, affected areas, Vicmap data, worldwide data (Overture Maps), road files. A new tool can use the same code.
- `fire-tower/`: one folder for each tool.
- `tests/source-check.html`: a page that tests if a browser can read the data sources.
- `tests/url-check.html`: a page that tests browser access to an address.
- `vendor/`: Leaflet (BSD-2-Clause), the Overpass font (OFL-1.1), geotiff.js (MIT) and shpjs (MIT).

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

## Search area planner: method

1. Load the terrain, the tree map, the paths, roads and water.
2. Calculate the walking time of the person from the last known point, in 16 directions, uphill and downhill. The rules are Naismith with the Aitken and Langmuir corrections (default), Tobler, or a model from GPS tracks (arXiv 2303.16065).
3. Distance statistics from earlier cases give the probability for each ring around the last known point. Inside a ring, a cell that is quick to reach gets more (weight = 1 / relative walking time squared). A set share (default 50%) goes to cells on a path or stream. Cells that the person could not reach get nothing.
4. Calculate the search effort of each cell: area / (search speed x sweep width). Sweep width = sight distance x 1.8, 1.6 or 1.1 (Koester and others, 2014).
5. Divide the most important ground into segments with equal effort: one team, one shift, 75% of the shift for the search. It costs more to cross a path or stream, so the edges follow them.
6. Path teams: each team takes the path with the most probability for each hour and returns to the base in time.
7. Area teams: time in the segment = shift - 2 x travel time. Coverage = people x time / effort. POD = 1 - exp(-coverage). Each shift uses the segments with the highest gain. Then the probabilities go down in the searched segments.

### Test results

- Walking rules agree with their published values. Walking times on flat ground are within 3% of the exact value in all directions.
- On flat ground without obstacles, the probability map agrees with the distance statistics within 3 percentage points.
- On practice terrain, 47 of 47 segments had between 94% and 103% of the planned work.
- Middle segment size on invented hills was 0.48 km2. A published guide gives approximately 0.65 km2 for one ground team in one period.

Nobody has compared the results with real searches. The share near paths, the search speeds and the sight distances are examples. The weight for the walking time is an assumption of this app, not a published model.

## Road isolation and recovery: method

1. Load the roads and addresses of the area. Remove trails, roads that the data marks as closed, and (as the default) 4WD tracks.
2. Connect each address to the nearest road, to a maximum of 1 km.
3. Find the road sections in each affected area, on each crossing line and near each damage point (50 m).
4. An address is isolated if no open road connects it to a road that crosses the edge of the area. A crossing in the affected area does not count.
5. For the crew plan, first find the path that reconnects the most addresses for each hour of work. Repeat until all are connected.
6. Put small streets that are near each other into one job for one crew. With more than 150 road sections, the app compares two methods: branches of the road network, and zones of streets that touch each other (for dense towns). The work in one job is 0.5 to 4 hours. Each job change has a cost of 3 minutes in the score. Give the jobs to the crews. A crew uses only roads that are open at that time. Then change the order many times and keep the best plan.

The problem is a crew scheduling and routing problem. The exact answer is not practical for a real area.

### Test results

- In 11 small invented networks with two crews, the plan was within 1% of the exact best plan. The tests calculate the exact plan with a separate method.
- The blocked sections agree with a simple point test on 60 random roads and a boundary with 300 corners.
- A test makes sure that no crew drives on a road that is still blocked.

### Assumptions and limits

- The app counts addresses, not people.
- It assumes that all roads that cross the edge of the area connect to the outside.
- It assumes that a road in an affected area is blocked. The user can mark it as open.
- Crew speeds are examples: assess 10 km/h, clear 2 km/h, 2 h for each blocked point. Driving speeds depend only on the road class.
- It ignores one-way streets, load limits, breaks, night work and the return to the base.
- The plan search has a time limit, so a slow device can give a slightly different plan.

## Data

- **Completeness:** the Vicmap server sends 5,000 records at most for each request and gives no error. `shared/vicmap.js` loads all pages and compares the total. Do not remove this check.
- **Terrain:** [Terrain Tiles](https://registry.opendata.aws/terrain-tiles) (Mapzen, AWS Open Data). See the [required attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- **Tree heights:** [Canopy Height Maps, version 2](https://registry.opendata.aws/dataforgood-fb-forestsv2/) (Meta and World Resources Institute, CC BY 4.0). The original server does not permit direct browser access, so the app uses the [copy on Source Cooperative](https://source.coop/tge-labs/meta-chm-v2).
- **Roads, addresses and fire history:** Vicmap Transport, Vicmap Address and Fire History, © State of Victoria, CC BY 4.0. The browser reads them from the government web feature service. They cover Victoria only.
- **Worldwide roads, buildings, addresses and place names:** [Overture Maps](https://overturemaps.org), newest release. The roads are © OpenStreetMap contributors, Open Database License. The browser finds the correct files in the Overture catalogue and reads only the parts that cover the area. If the addresses are less than 25% of the buildings, the app counts buildings.
- **Place search:** GeoNames, CC BY 4.0, stored in `vendor/geonames`. The search does not send text to a server.
- **Links:** `road-isolation/?area=west,south,east,north&data=world` opens an area.
- **OpenStreetMap query servers (Overpass):** not used. The public Overpass servers are overloaded, and their policy does not permit this type of use.
- **Base map:** OpenStreetMap standard tiles, for normal interactive use only. If the site gets much traffic, use a different tile provider. See the [tile policy](https://operations.osmfoundation.org/policies/tiles/).

## Licence

MIT. No warranty.

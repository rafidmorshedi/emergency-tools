// Loads the paths and the water in a separate thread, so the page stays quick.
import { loadPaths, loadWater } from '../shared/overture.js';
onmessage = async ({ data: { id, bounds } }) => {
  try {
    const part = [0, 0], tell = k => (done, all) => { part[k] = done / all; postMessage({ id, value: (part[0] + part[1]) / 2 }); };
    const [roads, water] = await Promise.all([loadPaths(bounds, tell(0)), loadWater(bounds, tell(1))]);
    postMessage({ id, result: { roads: roads.roads, water } });
  } catch (e) { postMessage({ id, error: e.message }); }
};

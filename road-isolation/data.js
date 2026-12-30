// Loads the worldwide data in a separate thread, so the page stays quick.
import { loadHomes, loadRoads } from '../shared/overture.js';
onmessage = async ({ data: { id, what, bounds } }) => {
  try {
    const onProgress = (done, all, count) => postMessage({ id, done, all, count });
    postMessage({ id, result: await (what === 'roads' ? loadRoads : loadHomes)(bounds, onProgress) });
  } catch (e) { postMessage({ id, error: e.message }); }
};

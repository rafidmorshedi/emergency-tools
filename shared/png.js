// Exact PNG decoder for elevation tiles.
// A canvas is not used, because some privacy browsers change canvas pixels.
// A change of 1 in the red channel moves the ground by 256 m.
const CHANNELS = { 0: 1, 2: 3, 3: 1, 6: 4 };

export async function decodePng(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47) throw new Error('The tile is not a PNG file.');
  let pos = 8, width, height, type, palette;
  const parts = [];
  while (pos < bytes.length) {
    const len = view.getUint32(pos);
    const name = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = pos + 8;
    if (name === 'IHDR') {
      width = view.getUint32(data); height = view.getUint32(data + 4); type = bytes[data + 9];
      if (bytes[data + 8] !== 8 || !(type in CHANNELS) || bytes[data + 12] !== 0) {
        throw new Error('The PNG format of the tile is not supported.');
      }
    } else if (name === 'PLTE') palette = bytes.subarray(data, data + len);
    else if (name === 'IDAT') parts.push(bytes.subarray(data, data + len));
    else if (name === 'IEND') break;
    pos = data + len + 4;
  }
  const stream = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const ch = CHANNELS[type], stride = width * ch;
  if (raw.length < (stride + 1) * height) throw new Error('The tile is not complete.');
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[dst + i - ch] : 0;
      const b = y ? px[dst + i - stride] : 0;
      const c = y && i >= ch ? px[dst + i - stride - ch] : 0;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) {
        const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + i] = raw[src + i] + p;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < 3; k++) {
      rgb[i * 3 + k] = type === 3 ? palette[px[i] * 3 + k] : type === 0 ? px[i] : px[i * ch + k];
    }
  }
  return { width, height, rgb };
}

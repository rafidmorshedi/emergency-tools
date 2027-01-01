// Priority queue with number arrays only, for code that runs many thousands of times.
export class FastHeap {
  constructor() { this.k = new Float64Array(1024); this.v = new Int32Array(1024); this.size = 0; }
  clear() { this.size = 0; }
  top() { return this.k[0]; }
  push(k, v) {
    let i = this.size++;
    if (i >= this.k.length) { const a = new Float64Array(2 * i), b = new Int32Array(2 * i); a.set(this.k); b.set(this.v); this.k = a; this.v = b; }
    const K = this.k, V = this.v;
    while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, out = V[0], n = --this.size, k = K[n], v = V[n];
    let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; }
    K[i] = k; V[i] = v;
    return out;
  }
}

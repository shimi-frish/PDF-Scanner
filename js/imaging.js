/* עיבוד תמונה: זיהוי דף, יישור פרספקטיבה ושיפור — JavaScript טהור, בלי ספריות */
(function (root) {
  'use strict';

  /* ---------- עזרי קנבס ---------- */
  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function scaledCanvas(src, sw, sh, maxSide) {
    const s = Math.min(1, maxSide / Math.max(sw, sh));
    const c = makeCanvas(sw * s, sh * s);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /* ---------- זיהוי הדף ---------- */
  function blur3(g, w, h) {
    const t = new Float32Array(w * h), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      t[i] = (g[x > 0 ? i - 1 : i] + 2 * g[i] + g[x < w - 1 ? i + 1 : i]) / 4;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      o[i] = (t[y > 0 ? i - w : i] + 2 * t[i] + t[y < h - 1 ? i + w : i]) / 4;
    }
    return o;
  }
  function otsu(g) {
    const hist = new Float64Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i] | 0]++;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sB = 0, best = 0, th = 127;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = g.length - wB;
      if (!wF) break;
      sB += t * hist[t];
      const d = sB / wB - (sum - sB) / wF;
      const v = wB * wF * d * d;
      if (v > best) { best = v; th = t; }
    }
    return th;
  }
  function morph(m, w, h, dilate) {
    const o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy));
        if (dilate) v |= m[yy * w + xx]; else v &= m[yy * w + xx];
      }
      o[y * w + x] = v;
    }
    return o;
  }
  // הרכיב המחובר הגדול ביותר
  function largestComponent(m, w, h) {
    const lab = new Int32Array(w * h), stack = new Int32Array(w * h);
    let best = 0, bestSize = 0, id = 0;
    for (let s = 0; s < w * h; s++) {
      if (!m[s] || lab[s]) continue;
      id++;
      let top = 0, size = 0;
      stack[top++] = s; lab[s] = id;
      while (top) {
        const i = stack[--top], x = i % w, y = (i / w) | 0;
        size++;
        if (x > 0 && m[i - 1] && !lab[i - 1]) { lab[i - 1] = id; stack[top++] = i - 1; }
        if (x < w - 1 && m[i + 1] && !lab[i + 1]) { lab[i + 1] = id; stack[top++] = i + 1; }
        if (y > 0 && m[i - w] && !lab[i - w]) { lab[i - w] = id; stack[top++] = i - w; }
        if (y < h - 1 && m[i + w] && !lab[i + w]) { lab[i + w] = id; stack[top++] = i + w; }
      }
      if (size > bestSize) { bestSize = size; best = id; }
    }
    return { lab, id: best, size: bestSize };
  }
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  function convexHull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lo = [], up = [];
    for (const p of pts) {
      while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
      lo.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
      up.push(p);
    }
    lo.pop(); up.pop();
    return lo.concat(up);
  }
  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < q.length; i++) {
      const p = q[i], n = q[(i + 1) % q.length];
      a += p[0] * n[1] - n[0] * p[1];
    }
    return Math.abs(a) / 2;
  }
  // המרובע בעל השטח המקסימלי שקודקודיו על הקמור
  function maxQuad(hull) {
    // דילול: מסירים את הקודקוד שתורם הכי פחות שטח, עד 60 נקודות
    const h = hull.slice();
    while (h.length > 60) {
      let bi = 0, bv = Infinity;
      for (let i = 0; i < h.length; i++) {
        const v = Math.abs(cross(h[(i + h.length - 1) % h.length], h[i], h[(i + 1) % h.length]));
        if (v < bv) { bv = v; bi = i; }
      }
      h.splice(bi, 1);
    }
    const n = h.length;
    if (n < 4) return null;
    let best = 0, q = null;
    for (let i = 0; i < n; i++) for (let k = i + 2; k < n; k++) {
      let a1 = 0, j1 = -1, a2 = 0, j2 = -1;
      for (let j = 0; j < n; j++) {
        if (j === i || j === k) continue;
        const v = Math.abs(cross(h[i], h[k], h[j]));
        if (j > i && j < k) { if (v > a1) { a1 = v; j1 = j; } }
        else if (v > a2) { a2 = v; j2 = j; }
      }
      if (j1 >= 0 && j2 >= 0 && a1 + a2 > best) { best = a1 + a2; q = [h[i], h[j1], h[k], h[j2]]; }
    }
    return q;
  }
  // סדר קבוע: שמאל-עליון, ימין-עליון, ימין-תחתון, שמאל-תחתון
  function orderQuad(q) {
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
    const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const s = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let first = 0;
    for (let i = 1; i < 4; i++) if (s[i][0] + s[i][1] < s[first][0] + s[first][1]) first = i;
    return [0, 1, 2, 3].map(i => s[(first + i) % 4]);
  }
  function anglesOk(q) {
    for (let i = 0; i < 4; i++) {
      const p = q[i], a = q[(i + 3) % 4], b = q[(i + 1) % 4];
      const v1 = [a[0] - p[0], a[1] - p[1]], v2 = [b[0] - p[0], b[1] - p[1]];
      const l = Math.hypot(...v1) * Math.hypot(...v2);
      if (!l) return false;
      const ang = Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / l))) * 180 / Math.PI;
      if (ang < 45 || ang > 135) return false;
    }
    return true;
  }
  // כמה מהיקף המרובע יושב על קצה אמיתי בתמונה
  function edgeSupport(q, grad, w, h, th) {
    let hit = 0, tot = 0;
    for (let s = 0; s < 4; s++) {
      const a = q[s], b = q[(s + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = -(b[1] - a[1]) / (len || 1), ny = (b[0] - a[0]) / (len || 1);
      for (let k = 2; k < 48; k++) {
        const t = k / 50;
        const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
        let found = false;
        for (let d = -4; d <= 4 && !found; d++) {
          const x = Math.round(px + nx * d), y = Math.round(py + ny * d);
          if (x >= 0 && y >= 0 && x < w && y < h && grad[y * w + x] > th) found = true;
        }
        if (found) hit++;
        tot++;
      }
    }
    return hit / tot;
  }
  function candidateFromMask(mask, w, h, grad, gth) {
    const comp = largestComponent(mask, w, h);
    if (comp.size < w * h * 0.1) return null;
    // נקודות קיצון בכל שורה ועמודה מספיקות לקמור
    const pts = [];
    for (let y = 0; y < h; y++) {
      let a = -1, b = -1;
      for (let x = 0; x < w; x++) if (comp.lab[y * w + x] === comp.id) { if (a < 0) a = x; b = x; }
      if (a >= 0) pts.push([a, y], [b, y]);
    }
    const q0 = maxQuad(convexHull(pts));
    if (!q0) return null;
    const q = orderQuad(q0);
    const area = polyArea(q), frac = area / (w * h);
    if (frac < 0.12 || frac > 0.985 || !anglesOk(q)) return null;
    const hullArea = polyArea(convexHull(pts));
    const rectness = area / Math.max(hullArea, 1);          // עד כמה הצורה באמת מרובעת
    const fill = Math.min(1, comp.size / area);
    if (rectness < 0.82 || fill < 0.55) return null;
    const support = edgeSupport(q, grad, w, h, gth);
    if (support < 0.45) return null;
    return { q, score: support * support * rectness * (0.4 + 0.6 * fill) * (0.35 + frac) };
  }
  /**
   * מחזיר ארבע פינות מנורמלות (0..1) או null אם לא זוהה דף בביטחון.
   * source: img / video / canvas, עם מידות sw,sh
   */
  function detectQuad(source, sw, sh) {
    const c = scaledCanvas(source, sw, sh, 360);
    const w = c.width, h = c.height;
    const d = c.getContext('2d').getImageData(0, 0, w, h).data;
    return detectQuadData(d, w, h);
  }
  function detectQuadData(d, w, h) {
    const lum = new Float32Array(w * h), low = new Float32Array(w * h);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      lum[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
      low[i] = Math.min(d[j], d[j + 1], d[j + 2]);   // מבליט נייר לבן על רקע צבעוני (עץ וכד')
    }
    const gl = blur3(blur3(lum, w, h), w, h), gm = blur3(blur3(low, w, h), w, h);
    const grad = new Float32Array(w * h);
    for (const g of [gl, gm]) {
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
        const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
        const m = Math.hypot(gx, gy);
        if (m > grad[i]) grad[i] = m;
      }
    }
    const sorted = Float32Array.from(grad).sort();
    const cands = [];
    const supportTh = Math.max(24, sorted[(sorted.length * 0.86) | 0]);
    // א. סף בהירות (נייר בהיר על רקע כהה יותר)
    for (const g of [gl, gm]) {
      const t = otsu(g);
      for (const off of [0, 25]) {
        let m = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) m[i] = g[i] > t + off ? 1 : 0;
        m = morph(morph(m, w, h, false), w, h, true);
        const r = candidateFromMask(m, w, h, grad, supportTh);
        if (r) cands.push(r);
      }
    }
    // ב. מבוסס קצוות: מציפים מהמסגרת, ומה שנשאר סגור הוא הדף
    for (const p of [0.88, 0.93]) {
      const th = Math.max(18, sorted[(sorted.length * p) | 0]);
      let e = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) e[i] = grad[i] > th ? 1 : 0;
      e = morph(e, w, h, true);
      const outside = new Uint8Array(w * h), st = [];
      const push = i => { if (!e[i] && !outside[i]) { outside[i] = 1; st.push(i); } };
      for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
      for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
      while (st.length) {
        const i = st.pop(), x = i % w;
        if (x > 0) push(i - 1);
        if (x < w - 1) push(i + 1);
        if (i >= w) push(i - w);
        if (i < w * (h - 1)) push(i + w);
      }
      const m = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) m[i] = outside[i] ? 0 : 1;
      const r = candidateFromMask(morph(m, w, h, false), w, h, grad, supportTh);
      if (r) cands.push(r);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    const q = cands[0].q;
    // כיווץ קל פנימה כדי לא להשאיר פס רקע בשולי הדף
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    return q.map(p => {
      const len = Math.hypot(p[0] - cx, p[1] - cy) || 1, k = Math.max(0, 1 - 1.4 / len);
      return { x: (cx + (p[0] - cx) * k + 0.5) / w, y: (cy + (p[1] - cy) * k + 0.5) / h };
    });
  }
  const fullQuad = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

  /* ---------- יישור פרספקטיבה ---------- */
  function solve(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      if (Math.abs(A[c][c]) < 1e-12) throw new Error('פינות לא תקינות');
      for (let r = c + 1; r < n; r++) {
        const f = A[r][c] / A[c][c];
        for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    const x = new Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
      x[r] = s / A[r][r];
    }
    return x;
  }
  // מידות הפלט לפי אורכי הצלעות; קרוב ל-A4 — מיושר ל-A4
  function outputSize(px, maxSide) {
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    let W = (dist(px[0], px[1]) + dist(px[3], px[2])) / 2;
    let H = (dist(px[0], px[3]) + dist(px[1], px[2])) / 2;
    const r = Math.max(W, H) / Math.max(1, Math.min(W, H));
    if (Math.abs(r - Math.SQRT2) < 0.09) {
      if (H >= W) W = H / Math.SQRT2; else H = W / Math.SQRT2;
    }
    const s = Math.min(1, maxSide / Math.max(W, H));
    return { w: Math.max(16, Math.round(W * s)), h: Math.max(16, Math.round(H * s)) };
  }
  function warp(srcCanvas, quad, maxSide) {
    const sw = srcCanvas.width, sh = srcCanvas.height;
    const px = quad.map(p => ({ x: p.x * sw, y: p.y * sh }));
    const { w, h } = outputSize(px, maxSide);
    const dst = [[0, 0], [w, 0], [w, h], [0, h]];
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [u, v] = dst[i], { x, y } = px[i];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
      A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
    }
    const [a, bb, cc, dd, e, f, g, hh] = solve(A, b);
    const s = srcCanvas.getContext('2d').getImageData(0, 0, sw, sh).data;
    const out = makeCanvas(w, h), octx = out.getContext('2d', { willReadFrequently: true });
    const img = octx.createImageData(w, h), o = img.data;
    for (let v = 0, j = 0; v < h; v++) {
      const vv = v + 0.5;
      for (let u = 0; u < w; u++, j += 4) {
        const uu = u + 0.5;
        const z = g * uu + hh * vv + 1;
        let x = (a * uu + bb * vv + cc) / z - 0.5, y = (dd * uu + e * vv + f) / z - 0.5;
        x = x < 0 ? 0 : x > sw - 1.001 ? sw - 1.001 : x;
        y = y < 0 ? 0 : y > sh - 1.001 ? sh - 1.001 : y;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        const i = (y0 * sw + x0) * 4, k = i + sw * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = s[i + ch] + (s[i + 4 + ch] - s[i + ch]) * fx;
          const bot = s[k + ch] + (s[k + 4 + ch] - s[k + ch]) * fx;
          o[j + ch] = top + (bot - top) * fy;
        }
        o[j + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return out;
  }

  /* ---------- שיפור תמונה ---------- */
  // הערכת תאורת הרקע: הבהיר ביותר בכל תא, הרחבה והחלקה
  function background(d, w, h) {
    const cell = Math.max(4, Math.round(Math.max(w, h) / 160));
    const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
    const maps = [new Float32Array(gw * gh), new Float32Array(gw * gh), new Float32Array(gw * gh)];
    for (let y = 0; y < h; y++) {
      const gy = (y / cell) | 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, k = gy * gw + ((x / cell) | 0);
        for (let ch = 0; ch < 3; ch++) if (d[i + ch] > maps[ch][k]) maps[ch][k] = d[i + ch];
      }
    }
    const pass = (m, r, isMax) => {
      const o = new Float32Array(gw * gh);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
        let acc = 0, n = 0;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          const v = m[yy * gw + xx];
          if (isMax) acc = Math.max(acc, v); else { acc += v; n++; }
        }
        o[y * gw + x] = isMax ? acc : acc / n;
      }
      return o;
    };
    return { maps: maps.map(m => pass(pass(m, 2, true), 4, false)), gw, gh, cell };
  }
  /** filter: 'auto' | 'gray' | 'bw' | 'original' — מחזיר קנבס חדש */
  function enhance(src, filter) {
    const w = src.width, h = src.height;
    const out = makeCanvas(w, h), ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    if (filter === 'original') return out;
    const img = ctx.getImageData(0, 0, w, h), d = img.data;
    const { maps, gw, gh, cell } = background(d, w, h);
    const lo = filter === 'bw' ? 140 : 45, hi = filter === 'bw' ? 215 : 232;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = (v - lo) * 255 / (hi - lo);
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(gh - 1.001, y / cell - 0.5)), y0 = fy | 0, ty = fy - y0;
      const y1 = Math.min(gh - 1, y0 + 1);
      for (let x = 0; x < w; x++) {
        const fx = Math.max(0, Math.min(gw - 1.001, x / cell - 0.5)), x0 = fx | 0, tx = fx - x0;
        const x1 = Math.min(gw - 1, x0 + 1);
        const i = (y * w + x) * 4;
        const n = [0, 0, 0];
        for (let ch = 0; ch < 3; ch++) {
          const m = maps[ch];
          const a = m[y0 * gw + x0] * (1 - tx) + m[y0 * gw + x1] * tx;
          const b = m[y1 * gw + x0] * (1 - tx) + m[y1 * gw + x1] * tx;
          const bg = Math.max(60, a * (1 - ty) + b * ty);   // רצפה: אזורים כהים באמת נשארים כהים
          n[ch] = Math.min(255, d[i + ch] * 255 / bg);
        }
        if (filter === 'auto') {
          d[i] = lut[n[0] | 0]; d[i + 1] = lut[n[1] | 0]; d[i + 2] = lut[n[2] | 0];
        } else {
          const gray = 0.299 * n[0] + 0.587 * n[1] + 0.114 * n[2];
          d[i] = d[i + 1] = d[i + 2] = lut[gray | 0];
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }
  function rotate(src, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return src;
    const swap = deg % 180 !== 0;
    const c = makeCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.translate(c.width / 2, c.height / 2);
    x.rotate(deg * Math.PI / 180);
    x.drawImage(src, -src.width / 2, -src.height / 2);
    return c;
  }

  root.Imaging = { makeCanvas, scaledCanvas, detectQuad, detectQuadData, fullQuad, orderQuad, warp, enhance, rotate };
})(typeof window !== 'undefined' ? window : globalThis);

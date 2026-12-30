// Ball and putter tracking. No DOM: takes RGBA frames, so it runs in tests too.
// Ground units are centimetres: x = right, y = towards the hole, measured on the mat.
export const BALL_CM = 4.27;

/** Homography (row-major 3x3) that maps each of 4 src points onto its dst point. */
export function homography(src, dst) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-10) return null;
    for (let r = 0; r < 8; r++) if (r !== c) {
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...A.map((r, i) => r[8] / r[i]), 1];
}
export const project = (H, x, y) => {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
};

/** Corners in order near-left, near-right, far-right, far-left. Returns a problem in words, or null. */
export function checkCorners(c) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4], d = c[(i + 2) % 4];
    const z = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
    if (Math.abs(z) < 50) return 'Spread the four pins out over the four marks.';
    if (sign && Math.sign(z) !== sign) return 'The pins cross over. Check the order 1, 2, 3, 4.';
    sign = Math.sign(z);
  }
  return sign > 0 ? 'Left and right are swapped. Number the marks as you look towards the hole.' : null;
}

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const median = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
/** Least-squares line: value = a + b * t */
export function line(ts, vs) {
  const mt = mean(ts), mv = mean(vs);
  let n = 0, d = 0;
  for (let i = 0; i < ts.length; i++) { n += (ts[i] - mt) * (vs[i] - mv); d += (ts[i] - mt) ** 2; }
  const b = d ? n / d : 0;
  return { a: mv - b * mt, b };
}

export class Tracker {
  /** corners: image points (near-left, near-right, far-right, far-left); w, l: that rectangle in cm. */
  constructor({ W, H, corners, w, l, camHeight = 100 }) {
    Object.assign(this, { W, H, w, l });
    // The ball's centre and the putter's top ride above the mat, nearer the camera, so they look bigger
    // and faster than they are by camHeight / (camHeight - height).
    this.k = (camHeight - BALL_CM / 2) / camHeight;
    const M = this.M = homography(corners, [[0, 0], [w, 0], [w, l], [0, l]]);
    this.toImage = homography([[0, 0], [w, 0], [w, l], [0, l]], corners);
    const n = W * H, gx = this.gx = new Float32Array(n), gy = this.gy = new Float32Array(n);
    this.area = new Float32Array(n);
    this.zone = new Uint8Array(n);
    const wRef = Math.sign(M[6] * corners[0][0] + M[7] * corners[0][1] + 1);
    const half = Math.max(w / 2, 22);
    const x0 = w / 2 - half - 3, x1 = w / 2 + half + 3;
    const list = [];
    this.maxY = -1e9; this.minY = 1e9;
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
      const q = M[6] * x + M[7] * y + 1;
      if (q * wRef <= 1e-6) continue;
      const [a, b] = project(M, x, y);
      gx[i] = a; gy[i] = b;
      if (a < x0 || a > x1 || b < -90 || b > l + 120) continue;
      const [ax, ay] = project(M, x + 1, y), [bx, by] = project(M, x, y + 1);
      const px = Math.abs((ax - a) * (by - b) - (ay - b) * (bx - a));
      if (px > 1.5) continue; // too coarse here to see a ball
      this.area[i] = px; this.zone[i] = 1; list.push(i);
      if (Math.abs(a - w / 2) < 3) { this.maxY = Math.max(this.maxY, b); this.minY = Math.min(this.minY, b); }
    }
    this.list = Int32Array.from(list);
    this.mark = new Int32Array(n); this.stamp = 0;
    this.stack = new Int32Array(n);
    this.diff = new Float32Array(n);
    this.bg = null; this.sticker = null; this.squareZero = 0;
    this.reset();
  }
  reset() {
    this.state = 'search'; this.p0 = null; this.track = []; this.putter = [];
    this.hold = null; this.goneSince = 0; this.quietUntil = 0; this.ignore = []; this.ball = null; this.covered = 0;
  }

  setBackground(px) {
    let r = 0, g = 0;
    for (const i of this.list) { r += px[i * 4]; g += px[i * 4 + 1]; }
    this.ch = r > g * 1.35 ? 1 : 0; // red shows white, yellow, orange and pink balls on most mats; green suits a red mat
    this.bg = new Float32Array(this.W * this.H);
    for (const i of this.list) this.bg[i] = px[i * 4 + this.ch];
    this.reset();
  }

  /** Learns the tape colour around an image point. Returns a problem in words, or null. */
  learnSticker(px, x, y) {
    const s = [0, 0, 0], m = [0, 0, 0]; let n = 0;
    for (let v = y - 1; v <= y + 1; v++) for (let u = x - 1; u <= x + 1; u++) {
      const i = (v * this.W + u) * 4;
      if (u < 0 || v < 0 || u >= this.W || v >= this.H) continue;
      for (let c = 0; c < 3; c++) s[c] += px[i + c]; n++;
    }
    if (!n) return 'Tap on the tape.';
    const sum = s[0] + s[1] + s[2] || 1, c = { r: s[0] / sum, g: s[1] / sum, sum: sum / n };
    const sat = 1 - 3 * Math.min(...s) / sum;
    if (sat < 0.3 || c.sum < 80) return 'That colour is too grey or too dark to follow. Use bright tape, such as pink, orange or blue.';
    for (const i of this.list) for (let k = 0; k < 3; k++) m[k] += px[i * 4 + k];
    const ms = m[0] + m[1] + m[2] || 1;
    if (Math.hypot(c.r - m[0] / ms, c.g - m[1] / ms) < 0.1) return 'That is too close to the colour of the mat. Tap the tape again, or use a different colour.';
    this.sticker = c; this.squareZero = 0;
    return null;
  }

  /** Connected blobs of zone pixels where test(i) holds. weight(i) sets each pixel's pull on the centre. */
  // bridge: a white line on the mat hides the strip of ball or putter lying over it, so a blob may continue
  // straight across a printed line. Not along it, or the ball would be joined to the putter behind it.
  blobs(test, weight, minArea, bridge = false) {
    const bg = this.bg;
    const { W, H, zone, mark, stack, gx, gy, area } = this, id = ++this.stamp, out = [];
    for (const s of this.list) {
      if (mark[s] === id || !test(s)) continue;
      let top = 0, a = 0, sw = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0, edge = false;
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      stack[top++] = s; mark[s] = id;
      while (top) {
        const i = stack[--top], wgt = weight(i) * area[i], X = gx[i], Y = gy[i], c = i % W;
        n++; a += area[i]; sw += wgt; sx += wgt * X; sy += wgt * Y; sxx += wgt * X * X; syy += wgt * Y * Y; sxy += wgt * X * Y;
        if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
        if (c === 0 || c === W - 1 || i < W || i >= W * (H - 1)) { edge = true; continue; }
        for (const j of [i - 1, i + 1, i - W, i + W]) {
          if (!zone[j]) edge = true;
          else if (mark[j] === id) continue;
          else if (test(j)) { mark[j] = id; stack[top++] = j; }
          else if (bridge && bg[j] > 130) {
            const d = j - i;
            for (let k = j + d, m = 0; m < 14 && k >= 0 && k < zone.length && zone[k]; k += d, m++) {
              const ex = Math.abs(gx[k] - X), ey = Math.abs(gy[k] - Y);
              if (ex > 2.2 || ey > 0.5 * ex) break;
              if (test(k)) { if (mark[k] !== id) { mark[k] = id; stack[top++] = k; } break; }
              if (bg[k] < 70 && bg[k - d] < 70) break; // past the line and still bare mat
            }
          }
        }
      }
      if (a < minArea || n < 6 || !sw) continue;
      const x = sx / sw, y = sy / sw;
      out.push({ x, y, area: a, n, edge, dx: x1 - x0, dy: y1 - y0, cxx: sxx / sw - x * x, cyy: syy / sw - y * y, cxy: sxy / sw - x * y });
    }
    return out;
  }

  /** Feed one frame. t in ms. Returns null, or {type:'ready'|'putt'|'lost'|'moved', ...}. */
  process(px, t) {
    if (!this.bg) return null;
    const { list, bg, diff, ch } = this;
    // Follow small exposure changes.
    const ratios = [], step = Math.max(1, list.length / 300 | 0);
    for (let k = 0; k < list.length; k += step) { const i = list[k]; if (bg[i] > 12) ratios.push(px[i * 4 + ch] / bg[i]); }
    const gain = ratios.length > 20 ? Math.min(2, Math.max(0.5, median(ratios))) : 1;
    let changed = 0;
    for (let k = 0; k < list.length; k++) {
      const i = list[k], d = px[i * 4 + ch] - bg[i] * gain;
      diff[i] = d;
      if (d > 32 || d < -45) changed++;
    }
    this.changed = changed / list.length;
    const fg = this.blobs(i => diff[i] > 32, i => Math.min(diff[i], 140), 3, true);

    if (this.sticker) this.trackPutter(px, t);
    if (t < this.quietUntil) return null;
    if (this.changed > 0.45) {
      this.movedSince ??= t;
      if (t - this.movedSince > 3000) { this.movedSince = t; this.state = 'search'; return { type: 'moved' }; }
    } else this.movedSince = null;

    return this.state === 'search' ? this.search(fg, t, px, gain) : this.watch(fg, t);
  }

  isStill(b) {
    return !b.edge && b.dx > 2.4 && b.dx < 9 && b.dy > 2.4 && b.dy < 9 && Math.max(b.dx, b.dy) / Math.min(b.dx, b.dy) < 2 && b.area > 6 && b.area < 42;
  }
  isRolling(b) {
    // A moving ball smears along its path, never across it.
    return !b.edge && b.dx > 2 && b.dx < 9 && b.dy > 2 && b.dy < 16 && b.area > 5 && b.area < 75;
  }

  /** Ball width in cm. A tilted view stretches the ball away from the camera, so the narrower way is the true one. */
  width(b) { return Math.min(b.dx, b.dy) * this.k; }

  /** Is the ball on the line to the hole, with room ahead? hand says which side the golfer stands. */
  lineup(hand = 'R') {
    if (this.tooFar) return { ok: false, text: 'Move the ball back, away from the hole' };
    const b = this.state === 'ready' ? this.p0 : this.ball;
    if (!b) return { ok: false, text: 'Place a ball, putter clear of it' };
    const off = b.x - this.w / 2, side = hand === 'L' ? -1 : 1; // a right-hander stands to the left of the line
    if (Math.abs(off) > 3) return { ok: false, text: `Move the ball ${Math.round(Math.abs(off))} cm ${off * side > 0 ? 'towards' : 'away from'} you` };
    return { ok: true, text: 'Lined up' };
  }

  search(fg, t, px, gain) {
    this.lastY = this.maxY - 45; // room needed ahead of the ball to time it
    const balls = fg.filter(b => this.isStill(b));
    const ok = balls.filter(b => b.y < this.lastY).sort((a, b) => Math.abs(a.x - this.w / 2) - Math.abs(b.x - this.w / 2));
    this.tooFar = !ok.length && balls.length > 0;
    const b = ok[0]; this.ball = b || null;
    if (!b) {
      this.hold = null;
      for (const i of this.list) if (this.diff[i] < 20 && this.diff[i] > -25) this.bg[i] += this.diff[i] * 0.02 / gain;
      return null;
    }
    if (!this.hold || Math.hypot(b.x - this.hold.x, b.y - this.hold.y) > 0.5) { this.hold = { x: b.x, y: b.y, t }; return null; }
    if (t - this.hold.t < 500) return null;
    this.state = 'ready'; this.p0 = { x: b.x, y: b.y }; this.track = []; this.goneSince = 0; this.hold = null;
    this.ignore = fg.filter(o => o !== b).map(o => ({ x: o.x, y: o.y }));
    return { type: 'ready', x: b.x, y: b.y, size: this.width(b) };
  }

  watch(fg, t) {
    const p0 = this.p0, tr = this.track, last = tr[tr.length - 1];
    const still = fg.find(b => this.isStill(b) && Math.hypot(b.x - p0.x, b.y - p0.y) < 2);
    if (still && !tr.length) { this.ball = still; p0.x += (still.x - p0.x) * 0.2; p0.y += (still.y - p0.y) * 0.2; }

    let best = null, bestErr = 1e9;
    for (const b of fg) {
      const dy = b.y - p0.y, dx = b.x - p0.x;
      if (dy < 2.5 || Math.abs(dx) > 2 + dy * 0.5 || !this.isRolling(b)) continue;
      if (this.ignore.some(o => Math.hypot(o.x - b.x, o.y - b.y) < 1.5)) continue;
      let err = -dy; // first sighting: the ball leads the putter
      if (tr.length > 1) {
        const q = tr[tr.length - 2], f = (t - last.t) / (last.t - q.t);
        err = Math.hypot(b.x - last.x - (last.x - q.x) * f, b.y - last.y - (last.y - q.y) * f);
        if (err > 12) continue;
      }
      if (last && b.y < last.y + 0.1) continue;
      if (err < bestErr) { best = b; bestErr = err; }
    }
    if (best) tr.push({ t, x: best.x, y: best.y });
    const end = tr[tr.length - 1];
    if (end) {
      if (end.y - p0.y > 70 || t - end.t > 130 || t - tr[0].t > 1300) {
        const putt = this.finish();
        this.track = [];
        if (putt) { this.state = 'search'; this.ball = null; this.quietUntil = t + 1200; return putt; }
      }
      return null;
    }
    // The putter may hide the ball at address, so only give up when the spot is bare mat.
    let on = 0, all = 0;
    for (const i of this.list) if (this.bg[i] < 150 && Math.hypot(this.gx[i] - p0.x, this.gy[i] - p0.y) < 1.8) { all++; if (Math.abs(this.diff[i]) > 25) on++; }
    this.covered = on / (all || 1);
    if (this.covered < 0.4) {
      this.goneSince ||= t;
      if (t - this.goneSince > 700) { this.state = 'search'; this.ball = null; this.putter = []; return { type: 'lost' }; }
    } else this.goneSince = 0;
    // The ball was re-placed a little way off.
    const moved = this.covered < 0.4 && fg.find(b => this.isStill(b) && b.y < this.lastY && Math.hypot(b.x - p0.x, b.y - p0.y) < 6);
    if (moved && !still) {
      if (this.hold && Math.hypot(moved.x - this.hold.x, moved.y - this.hold.y) < 0.4) {
        if (t - this.hold.t > 400) { this.p0 = { x: moved.x, y: moved.y }; this.hold = null; }
      } else this.hold = { x: moved.x, y: moved.y, t };
    }
    return null;
  }

  finish() {
    let pts = this.track.filter(p => p.y - this.p0.y < 62);
    if (pts.length < 3) pts = this.track;
    if (pts.length < 3) return null;
    let fx, fy, rms;
    for (let pass = 0; pass < 3; pass++) {
      const ts = pts.map(p => p.t);
      fx = line(ts, pts.map(p => p.x)); fy = line(ts, pts.map(p => p.y));
      const e = pts.map(p => Math.hypot(p.x - fx.a - fx.b * p.t, p.y - fy.a - fy.b * p.t));
      rms = Math.sqrt(mean(e.map(v => v * v)));
      const worst = e.indexOf(Math.max(...e));
      if (e[worst] < 1 || pts.length < 5) break;
      pts = pts.filter((_, i) => i !== worst);
    }
    const span = pts[pts.length - 1].y - pts[0].y;
    const speed = Math.hypot(fx.b, fy.b) * 10 * this.k; // cm/ms -> m/s
    const dir = Math.atan2(fx.b, fy.b) * 180 / Math.PI;
    if (rms > 1.5 || span < 5 || speed < 0.2 || speed > 9 || Math.abs(dir) > 25) return null;
    const t0 = (this.p0.y - fy.a) / fy.b;
    return { type: 'putt', speed, dir, impact: t0, frames: pts.length, rms, ball: pts.map(p => ({ ...p })), start: { ...this.p0 }, ...this.stroke(t0) };
  }

  trackPutter(px, t) {
    const s = this.sticker, p0 = this.p0;
    const test = i => {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], sum = r + g + b;
      return sum > 60 && Math.abs(r / sum - s.r) < 0.075 && Math.abs(g / sum - s.g) < 0.075 && 1 - 3 * Math.min(r, g, b) / sum > 0.2;
    };
    const b = this.blobs(test, () => 1, 0.8).filter(b => !p0 || (b.y > p0.y - 75 && b.y < p0.y + 45)).sort((a, c) => c.area - a.area)[0];
    this.head = b || null;
    if (!b) return;
    // The tape runs along the face, so its long axis gives the face angle.
    const ang = 0.5 * Math.atan2(2 * b.cxy, b.cxx - b.cyy);
    const root = Math.hypot(b.cxx - b.cyy, 2 * b.cxy), big = (b.cxx + b.cyy + root) / 2, small = (b.cxx + b.cyy - root) / 2;
    const long = big > 4 * Math.max(small, 1e-6) && !b.edge;
    b.face = long && Math.abs(ang) < 0.8 ? -ang * 180 / Math.PI : null;
    this.putter.push({ t, x: b.x, y: b.y, face: b.face });
    while (this.putter.length && t - this.putter[0].t > 6000) this.putter.shift();
  }
  /** Call with the putter held square to the line: tape is never stuck on perfectly straight. */
  setSquare() {
    if (this.head?.face == null) return false;
    const f = this.putter.slice(-10).map(p => p.face).filter(v => v != null);
    this.squareZero = median(f);
    return true;
  }

  stroke(t0) {
    const p = this.putter.filter(q => q.t <= t0 + 120);
    const near = p.filter(q => Math.abs(q.t - t0) <= 75), before = p.filter(q => q.t <= t0 + 4 && q.t >= t0 - 90);
    const out = {};
    if (near.length < 3 || before.length < 2) return out;
    const f = near.filter(q => q.face != null);
    if (f.length >= 3) { const l = line(f.map(q => q.t - t0), f.map(q => q.face)); out.face = l.a - this.squareZero; }
    const lx = line(near.map(q => q.t), near.map(q => q.x)), ly = line(near.map(q => q.t), near.map(q => q.y));
    if (ly.b > 0) out.path = Math.atan2(lx.b, ly.b) * 180 / Math.PI;
    const s = line(before.map(q => q.t), before.map(q => q.y));
    if (s.b > 0) out.headSpeed = s.b * 10 * this.k;
    // Top of the backswing, then back to where the head last rested.
    const pre = p.filter(q => q.t <= t0);
    let top = pre.length - 1;
    while (top > 0 && pre[top - 1].y <= pre[top].y + 0.15) top--;
    // Through the slow turn at the top there may be ties, so take the lowest point of the last second.
    for (let i = top; i >= 0 && pre[top].t - pre[i].t < 150; i--) if (pre[i].y < pre[top].y) top = i;
    let start = top;
    while (start > 0) {
      const back = pre.filter((q, i) => i < start && pre[start].t - q.t <= 110);
      if (!back.length) break;
      if (Math.max(...back.map(q => q.y)) - pre[start].y < 0.35 && pre[start].y - pre[top].y > 1) break;
      start--;
    }
    const len = (pre[start].y - pre[top].y) * this.k;
    if (len > 2 && t0 - pre[top].t > 60 && start > 0) {
      out.backswing = len; out.backTime = pre[top].t - pre[start].t; out.downTime = t0 - pre[top].t;
    }
    return out;
  }
}

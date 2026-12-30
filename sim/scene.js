// Draws the green on a canvas. World in metres: x right, y towards the hole, z up.
import { HOLE_R, BALL_R } from './physics.js';

export class Scene {
  constructor(canvas) {
    this.cv = canvas; this.g = canvas.getContext('2d'); this.o = { hole: 3, view: 'line', hand: 'R', side: 0, up: 0, aim: 0 };
    this.ball = [0, 0]; this.trail = []; this.anim = 0;
    this.ro = new ResizeObserver(() => { this.size(); this.draw(); }); this.ro.observe(canvas);
  }
  size() {
    const r = this.cv.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    this.w = r.width; this.h = r.height; this.cv.width = r.width * d; this.cv.height = r.height * d; this.g.setTransform(d, 0, 0, d, 0, 0);
  }
  set(o) { Object.assign(this.o, o); if (!this.anim) this.draw(); }
  reset() { cancelAnimationFrame(this.anim); this.anim = 0; this.ball = [0, 0]; this.trail = []; this.sunk = false; this.draw(); }
  /** Plays a rolled putt; resolves when the ball stops. */
  play(roll) {
    cancelAnimationFrame(this.anim); this.trail = []; this.sunk = false;
    const t0 = performance.now(), end = (roll.path.length - 1) * roll.step;
    return new Promise(done => {
      const tick = now => {
        const t = Math.max(0, (now - t0) / 1000), k = Math.min(roll.path.length - 1, t / roll.step), i = k | 0, f = k - i;
        const a = roll.path[i], b = roll.path[Math.min(i + 1, roll.path.length - 1)];
        this.ball = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        this.trail = roll.path.slice(0, i + 1);
        if (t >= end) { this.sunk = roll.holed; this.anim = 0; this.draw(); done(); return; }
        this.draw(); this.anim = requestAnimationFrame(tick);
      };
      this.anim = requestAnimationFrame(tick);
    });
  }
  camera() {
    const { hole, view, hand } = this.o, far = Math.max(hole, this.ball[1]);
    let pos, look;
    if (view === 'side') {
      // Where the golfer stands, looking across the line: a right-hander sees the putt run to the left.
      const s = hand === 'L' ? 1 : -1, span = Math.max(1.6, far), aspect = this.w / this.h;
      const back = Math.max(2, span * 0.62 / Math.min(1.6, aspect) + 0.6);
      pos = [s * back, span / 2, back * 0.42 + 0.3]; look = [0, span / 2, 0];
      this.f = this.w / 2 / ((span / 2 + 0.35) / back) * 0.92;
    } else {
      const go = Math.min(this.ball[1], hole) * 0.55;
      pos = [0, go - 1.5, 1.25 + hole * 0.02]; look = [0, go + Math.max(2.2, (hole - go) * 0.75), 0];
      this.f = Math.min(this.w * 1.15, this.h * 1.25);
    }
    const sub = pos.map((v, i) => look[i] - v), l = Math.hypot(...sub);
    this.F = sub.map(v => v / l);
    const r = Math.hypot(this.F[0], this.F[1]);
    this.R = [this.F[1] / r, -this.F[0] / r, 0];
    this.U = [this.R[1] * this.F[2], -this.R[0] * this.F[2], this.R[0] * this.F[1] - this.R[1] * this.F[0]];
    this.pos = pos; this.horizon = this.h * 0.46 + this.f * this.F[2] / Math.hypot(this.F[0], this.F[1]);
  }
  cam(x, y, z = 0) {
    const d = [x - this.pos[0], y - this.pos[1], z - this.pos[2]], dot = a => a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
    return [dot(this.R), dot(this.U), dot(this.F)];
  }
  px(c) { return [this.w / 2 + this.f * c[0] / c[2], this.h * 0.46 - this.f * c[1] / c[2], this.f / c[2]]; }
  poly(pts, fill, stroke, lw = 1) {
    const c = pts.map(p => this.cam(...p)), out = [], N = 0.15;
    for (let i = 0; i < c.length; i++) {
      const a = c[i], b = c[(i + 1) % c.length];
      if (a[2] >= N) out.push(a);
      if ((a[2] < N) !== (b[2] < N)) { const t = (N - a[2]) / (b[2] - a[2]); out.push(a.map((v, k) => v + (b[k] - v) * t)); }
    }
    if (out.length < 2) return;
    const g = this.g; g.beginPath();
    out.forEach((q, i) => { const [x, y] = this.px(q); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.closePath(); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
  }
  ring(x, y, r, fill, stroke, lw) { this.poly(Array.from({ length: 28 }, (_, i) => [x + r * Math.cos(i * Math.PI / 14), y + r * Math.sin(i * Math.PI / 14)]), fill, stroke, lw); }

  draw() {
    if (!this.w) this.size(); if (!this.w || !this.h) return;
    const { g, w, h, o } = this; this.camera();
    const hz = Math.max(this.horizon, 0);
    let s = g.createLinearGradient(0, 0, 0, Math.max(hz, 1));
    s.addColorStop(0, '#1b3a4a'); s.addColorStop(0.55, '#c98a4b'); s.addColorStop(1, '#f6d58d');
    g.fillStyle = s; g.fillRect(0, 0, w, h);
    if (hz > 0) {
      g.fillStyle = '#fff1c4'; g.beginPath(); g.arc(w * 0.72, hz - h * 0.05, h * 0.035, 0, 7); g.fill();
      const ridge = (col, amp, base, q) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w + 8; x += 8) { const u = x / w; g.lineTo(x, hz - h * base - h * amp * (Math.sin(u * q + 1) + Math.sin(u * q * 2.3 + 4) * 0.5 + 1)); } g.lineTo(w + 8, h); g.fill(); };
      ridge('#6d6a4a', 0.022, 0.02, 5); ridge('#2f4a33', 0.014, 0.004, 9);
      g.fillStyle = '#1d3424';
      for (let i = 0; i < 26; i++) { // tree line, thinner behind the flag
        const x = w * ((i * 0.618) % 1), d = Math.abs(x / w - 0.5); if (d < 0.1) continue;
        const r = h * (0.018 + 0.03 * ((i * 0.37) % 1)) * (0.6 + d); g.beginPath(); g.ellipse(x, hz - r * 0.8, r * 0.8, r * 1.2, 0, 0, 7); g.fill();
      }
    }
    // Rough, then the green in mowing stripes.
    g.fillStyle = '#35582f'; g.fillRect(0, Math.max(0, hz), w, h);
    const Y1 = Math.max(o.hole * 1.5, this.ball[1] + 3, o.hole + 3), Y0 = -3, X = Math.max(4, o.hole * 0.7), n = 14;
    this.poly([[-X - 1, Y0], [X + 1, Y0], [X + 1, Y1 + 1.2], [-X - 1, Y1 + 1.2]], '#437038');
    for (let i = 0; i < n; i++) { const a = -X + 2 * X * i / n, b = a + 2 * X / n; this.poly([[a, Y0], [b, Y0], [b, Y1], [a, Y1]], i % 2 ? '#5f9a4c' : '#68a554'); }
    // Slope arrows point downhill.
    if (o.side || o.up) {
      const m = Math.hypot(o.side, o.up), dx = o.side / m, dy = -o.up / m, L = 0.12 + 0.06 * m;
      for (let y = 0.6; y < o.hole + 0.6; y += Math.max(0.7, o.hole / 8)) for (const x of [-0.9, 0.9]) {
        const p = (u, v) => [x + dx * u - dy * v, y + dy * u + dx * v];
        this.poly([p(L, 0), p(-L * 0.4, L * 0.45), p(-L * 0.1, 0), p(-L * 0.4, -L * 0.45)], 'rgba(242,232,207,.55)');
      }
    }
    // Aim line, where the mat's line points.
    const al = Math.hypot(o.aim, o.hole), ux = o.aim / al, uy = o.hole / al, W = 0.006 + o.hole * 0.0012;
    for (let d = 0.15; d < al; d += 0.3) { const e = Math.min(d + 0.14, al); this.poly([[ux * d - W, uy * d], [ux * d + W, uy * d], [ux * e + W, uy * e], [ux * e - W, uy * e]], 'rgba(242,232,207,.5)'); }
    // Hole and flag. Far holes are drawn a little larger so they stay visible.
    const c = this.cam(0, o.hole), big = Math.max(1, 5 / (HOLE_R * this.f / c[2]));
    this.ring(0, o.hole, HOLE_R * big, '#0c1811', 'rgba(255,255,255,.75)', 1.5);
    const near = Math.abs(this.ball[1] - o.hole) < 0.6 && this.ball[1] > 0.1;
    g.globalAlpha = near ? 0.35 : 1;
    const a = this.px(c), b = this.px(this.cam(0, o.hole, 1.6));
    g.strokeStyle = '#f2e8cf'; g.lineWidth = Math.max(1.5, a[2] * 0.012); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
    const fl = (a[1] - b[1]) * 0.26; g.fillStyle = '#d0402b'; g.beginPath(); g.moveTo(b[0], b[1]); g.lineTo(b[0] + fl * 1.5, b[1] + fl * 0.5); g.lineTo(b[0], b[1] + fl); g.fill();
    g.globalAlpha = 1;
    // Trail and ball.
    if (this.trail.length > 1) {
      g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 2.5; g.lineJoin = 'round'; g.beginPath(); let on = false;
      for (const p of this.trail) { const q = this.cam(p[0], p[1], 0.004); if (q[2] < 0.15) { on = false; continue; } const [x, y] = this.px(q); on ? g.lineTo(x, y) : g.moveTo(x, y); on = true; }
      g.stroke();
    }
    if (!this.sunk) {
      const q = this.cam(this.ball[0], this.ball[1], BALL_R);
      if (q[2] > 0.15) {
        const [x, y, k] = this.px(q), r = Math.max(4, BALL_R * k);
        g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.ellipse(x - r * 0.5, y + r * 0.85, r * 1.2, r * 0.4, 0, 0, 7); g.fill();
        const rg = g.createRadialGradient(x + r * 0.35, y - r * 0.4, r * 0.1, x, y, r); rg.addColorStop(0, '#fff'); rg.addColorStop(1, '#c9c4b4');
        g.fillStyle = rg; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
    }
  }
}

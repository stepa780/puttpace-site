// Green physics. Metres and seconds. x = right of the aim line, y = towards the hole.
export const FT = 0.3048, MPH = 0.44704, G = 9.81;
export const HOLE_R = 0.054, BALL_R = 0.02135;

// Share of the launch energy left once the ball stops skidding and rolls. It cannot be measured from
// the camera, so it is an assumption; the "Distance trim" setting scales the result to match your green.
export const ROLL = 0.84;

// A Stimpmeter releases the ball at 1.83 m/s, so the green speed gives the rolling deceleration.
export const decel = stimp => 1.83 ** 2 / (2 * stimp * FT);
export const flatDistance = (v, stimp, trim = 1) => v * v * ROLL * trim / (2 * decel(stimp));
export const speedFor = (dist, stimp, trim = 1) => Math.sqrt(2 * decel(stimp) * dist / (ROLL * trim));

/**
 * Rolls a putt.
 * dir: launch direction in degrees, right positive, from the mat's line.
 * aim: where the mat's line points, metres right of the hole.
 * side: slope in %, positive falls to the right. up: slope in %, positive is uphill.
 */
export function roll({ speed, dir, hole, stimp, side = 0, up = 0, aim = 0, trim = 1 }) {
  const a = decel(stimp), dt = 1 / 240;
  const th = dir * Math.PI / 180 + Math.atan2(aim, hole);
  const v0 = speed * Math.sqrt(ROLL * trim);
  let x = 0, y = 0, vx = v0 * Math.sin(th), vy = v0 * Math.cos(th);
  const gx = G * side / 100, gy = -G * up / 100;
  const path = [[0, 0]];
  let holed = false, wasOver = false, closest = Infinity, length = 0, n = 0;
  while (n++ < 240 * 40) {
    const v = Math.hypot(vx, vy);
    if (v < 0.012) break;
    vx += (gx - a * vx / v) * dt; vy += (gy - a * vy / v) * dt;
    x += vx * dt; y += vy * dt; length += Math.hypot(vx, vy) * dt;
    const dx = x, dy = y - hole, d = Math.hypot(dx, dy);
    closest = Math.min(closest, d);
    if (d < HOLE_R) {
      if (!wasOver) {
        // How far off-centre the ball crosses the cup decides how fast it may be going and still drop.
        const s = Math.hypot(vx, vy), off = Math.abs(dx * vy - dy * vx) / s;
        if (s < 1.63 * (1 - (off / HOLE_R) ** 2)) { holed = true; x = 0; y = hole; }
      }
      wasOver = true;
    }
    if (n % 4 === 0 || holed) path.push([x, y]);
    if (holed) break;
  }
  if (!holed) path.push([x, y]);
  return { path, step: 4 * dt, holed, length, x, long: y - hole, leave: holed ? 0 : Math.hypot(x, y - hole), closest };
}

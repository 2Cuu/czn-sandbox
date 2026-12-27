// SPDX-License-Identifier: MIT OR Apache-2.0
// Interpolation curves between keyframes (Spine 3.8 SCSP: linear, stepped, or 10-segment LUT).

export const LINEAR = 'linear';
export const STEPPED = 'stepped';

/** Maps linear progress `t` in [0, 1] to eased progress using Spine 3.8's native 10-segment LUT. */
export function ease(curve, t) {
  if (t <= 0) t = 0;
  else if (t >= 1) t = 1;
  if (curve === LINEAR || !curve) return t;
  if (curve === STEPPED) return 0;
  const lut = curve.lut;
  if (!lut) return t;
  let px = 0, py = 0;
  for (let i = 0; i < 18; i += 2) {
    const x = lut[i], y = lut[i + 1];
    if (t <= x) return py + (y - py) * (x === px ? 0 : (t - px) / (x - px));
    px = x; py = y;
  }
  return py + (1 - py) * (1 === px ? 0 : (t - px) / (1 - px));
}

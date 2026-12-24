// Generates src/lib/land-dots.ts: an equal-area dot grid over land, sampled
// from Natural Earth 110m land polygons. The 3D globe in
// src/components/globe.tsx projects these unit vectors on a canvas.
//   curl -o /tmp/opencode/land110.json https://raw.githubusercontent.com/martynafford/natural-earth-geojson/master/110m/physical/ne_110m_land.json
//   node scripts/generate-land-dots.mjs /tmp/opencode/land110.json
import { writeFileSync, readFileSync } from "node:fs";

const STEP_DEG = 1.9; // nominal spacing between dots on the sphere

const geo = JSON.parse(readFileSync(process.argv[2] || "/tmp/opencode/land110.json", "utf8"));

// flatten all polygons (exterior + holes) with a bbox
const polys = [];
for (const f of geo.features) {
  const g = f.geometry;
  const list = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  for (const poly of list) {
    const rings = poly.map((ring) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      return { ring, minX, maxX, minY, maxY };
    });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const r of rings) {
      if (r.minX < minX) minX = r.minX;
      if (r.maxX > maxX) maxX = r.maxX;
      if (r.minY < minY) minY = r.minY;
      if (r.maxY > maxY) maxY = r.maxY;
    }
    polys.push({ rings, minX, maxX, minY, maxY });
  }
}

function inRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function isLand(lat, lng) {
  for (const p of polys) {
    if (lng < p.minX || lng > p.maxX || lat < p.minY || lat > p.maxY) continue;
    // even-odd across all rings of the polygon (handles holes)
    let inside = false;
    for (const r of p.rings) {
      if (lng < r.minX || lng > r.maxX || lat < r.minY || lat > r.maxY) continue;
      if (inRing(r.ring, lng, lat)) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

// equal-area sampling: longitude step shrinks with cos(lat) so dots keep an
// even spacing on the sphere (denser rows near the poles, none bunched)
const dots = [];
for (let lat = -86; lat <= 86; lat += STEP_DEG) {
  const cos = Math.max(Math.cos((lat * Math.PI) / 180), 0.05);
  const lonStep = STEP_DEG / cos;
  for (let lng = -180; lng < 180; lng += lonStep) {
    if (isLand(lat, lng)) dots.push([Math.round(lat * 10) / 10, Math.round(lng * 10) / 10]);
  }
}

const body = dots.map(([la, lo]) => `${la},${lo}`).join(", ");
const out = `// GENERATED FILE — do not edit by hand.
// Dot-matrix world: equal-area dot grid over land, sampled ${STEP_DEG}° from
// Natural Earth 110m. Flat [lat, lng, lat, lng, ...] pairs.
// Regenerate with scripts/generate-land-dots.mjs if the sampling changes.
export const landDots: number[] = [${body}];
`;
writeFileSync(new URL("../src/lib/land-dots.ts", import.meta.url), out);
console.log(`wrote ${dots.length} dots`);

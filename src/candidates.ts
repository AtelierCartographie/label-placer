import { flushAlignment, leaderGeometry, symbolExtent } from './leader.ts';
import { boxRelation, boxSlots, pointInRings, ringsBox } from './polygon.ts';
import type { Box, LabelInput, LeaderStyle, Placement, Point, Position, TextAnchor } from './types.ts';

export interface Candidate {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cost: number;
  placement: Placement;
  ring: number;
  textAnchor: TextAnchor;
  baseline: 'top' | 'middle' | 'bottom';
  leader: Point[] | null;
  /** 0 for the label's own size, k for its `layouts[k - 1]`. */
  layout: number;
  /** Over its polygon's outline, the share of the box out of it: onto the neighbours. */
  overflow: number;
  /**
   * Static hard coverage of a blocked candidate, as an area: hard obstacles under the box,
   * a strip one label height wide along the leader where it crosses one, the box out of
   * bounds. Zero for a clean candidate.
   */
  hard: number;
  /**
   * For a label set next to its symbol without a leader: the box and the gap up to the symbol's
   * edge, which ties them. No leader may run through it, between a name and what it names.
   */
  tie: Box | null;
  /** Bounding box of the label box and its leader. */
  bx0: number;
  by0: number;
  bx1: number;
  by1: number;
}

export interface CandidateSettings {
  positions: Position[];
  gap: number;
  inside: boolean;
  rings: number[];
  leaderStyle: LeaderStyle;
  symbolGap: number;
  minGap: number;
  leaderBaseCost: number;
  leaderLengthCost: number;
  areaOverflowCost: number;
  unit: number;
}

const DIRECTIONS: Record<Position, [dx: -1 | 0 | 1, dy: -1 | 0 | 1]> = {
  'top-right': [1, -1],
  'top-left': [-1, -1],
  'bottom-right': [1, 1],
  'bottom-left': [-1, 1],
  right: [1, 0],
  left: [-1, 0],
  top: [0, -1],
  bottom: [0, 1]
};

/** The practice of the Atelier de cartographie: sides first, right, above, left, below, then corners. */
export const DEFAULT_POSITIONS: Position[] = ['right', 'top', 'left', 'bottom', 'top-right', 'top-left', 'bottom-right', 'bottom-left'];

const INSIDE_COST = -1;

export function makeCandidate(
  box: Box,
  cost: number,
  placement: Placement,
  ring: number,
  textAnchor: Candidate['textAnchor'],
  baseline: Candidate['baseline'],
  leader: Point[] | null
): Candidate {
  let [bx0, by0, bx1, by1] = box;
  if (leader)
    for (const [x, y] of leader) {
      bx0 = Math.min(bx0, x);
      by0 = Math.min(by0, y);
      bx1 = Math.max(bx1, x);
      by1 = Math.max(by1, y);
    }
  return { x0: box[0], y0: box[1], x1: box[2], y1: box[3], cost, placement, ring, textAnchor, baseline, leader, layout: 0, overflow: 0, hard: 0, tie: null, bx0, by0, bx1, by1 };
}

/** Grid of offsets, in label heights, for a label inside its polygon: nearest to the anchor first. */
const POLYGON_OFFSETS: Point[] = [];
for (let dy = -6; dy <= 6; dy++) for (let dx = -8; dx <= 8; dx++) POLYGON_OFFSETS.push([dx / 2, dy / 2]);
POLYGON_OFFSETS.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
/** Cost of moving a label inside its polygon away from its anchor, per label height. */
const POLYGON_SHIFT_COST = 0.5;
/** Most candidates over the outline, nearest the anchor first, and their largest share out of the polygon. */
const POLYGON_OVERFLOWS = 8;
const MAX_OVERFLOW = 0.4;
/** Over its outline, a label costs as much as a side spot next to it, and more for its share out. */
const OVERFLOW_BASE_COST = 3;
/** Cost of a box all out of its polygon, for its share over the outline. */
const OVERFLOW_COST = 6;
/** Extra cost of a polygon label's taller layout out of its polygon. */
const OUTSIDE_TALLER_COST = 2;
/** Shift beyond which, in label heights, moving further inside the polygon costs a tenth as much. */
const POLYGON_FAR_SHIFT = 4;
/** Extra cost of a polygon label next to its area, with the short leader into it: in the area reads better. */
const TICK_COST = 2;
/** And more again without it, where another leader stands in its way: better than far off on a leader. */
const NO_TICK_COST = 4;
/** Most slots kept from the scanlines, beyond the grid around the anchor. */
const POLYGON_SLOTS = 12;

/** Share of the box in the rings, sampled on a 5 × 3 grid. */
export function boxShareIn([x0, y0, x1, y1]: Box, rings: Point[][]): number {
  let n = 0;
  for (let a = 0; a < 5; a++) for (let b = 0; b < 3; b++) if (pointInRings(x0 + ((a + 0.5) / 5) * (x1 - x0), y0 + ((b + 0.5) / 3) * (y1 - y0), rings)) n++;
  return n / 15;
}

/** Candidates of a movable label, in each of its layouts, sorted by cost. */
export function buildCandidates(label: LabelInput, s: CandidateSettings): Candidate[] {
  const out = layoutCandidates(label, label.width, label.height, s);
  label.layouts?.forEach((l, k) => {
    if (!(l.width > 0 && l.height > 0)) return;
    // Broken over more lines to fit in its polygon, a name reads better on one line out of it.
    const taller = label.symbol?.type === 'polygon' && l.height > label.height ? OUTSIDE_TALLER_COST : 0;
    for (const c of layoutCandidates(label, l.width, l.height, s)) {
      c.cost += (l.cost ?? 0.5) + (c.placement === 'center' ? 0 : taller);
      c.layout = k + 1;
      out.push(c);
    }
  });
  return out.sort((a, b) => a.cost - b.cost);
}

function layoutCandidates(label: LabelInput, w: number, h: number, s: CandidateSettings): Candidate[] {
  const { x, y, symbol } = label;
  const out: Candidate[] = [];

  if (symbol?.type === 'polygon') {
    if (s.inside) {
      const bbox = ringsBox(symbol.rings);
      const overflows: Candidate[] = [];
      let overflowing = 0;
      for (const [ox, oy] of POLYGON_OFFSETS) {
        const cx = x + ox * s.unit;
        const cy = y + oy * s.unit;
        const box: Box = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
        const relation = boxRelation(box, symbol.rings, bbox);
        if (relation === 'inside') out.push(makeCandidate(box, INSIDE_COST + POLYGON_SHIFT_COST * Math.hypot(ox, oy), 'center', 0, 'middle', 'middle', null));
        else if (relation === 'crossing' && overflowing < POLYGON_OVERFLOWS) {
          // A little over the outline, onto the neighbours: worse than next to it, better than far off on a leader.
          const share = 1 - boxShareIn(box, symbol.rings);
          if (share <= MAX_OVERFLOW && pointInRings(cx, cy, symbol.rings)) {
            const c = makeCandidate(box, OVERFLOW_BASE_COST + POLYGON_SHIFT_COST * Math.hypot(ox, oy) + OVERFLOW_COST * share, 'center', 0, 'middle', 'middle', null);
            c.overflow = Math.max(share, 1 / 15);
            overflows.push(c);
            overflowing++;
          }
        }
      }
      // Farther, wherever the box fits: the slots of the scanlines, nearest first, apart from each other.
      const kept: Point[] = out.map((c) => [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2]);
      const apart = Math.max(s.unit, h);
      const slots = boxSlots(symbol.rings, w, h, bbox).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
      let added = 0;
      for (const slot of slots) {
        if (added >= POLYGON_SLOTS) break;
        if (kept.some(([kx, ky]) => Math.abs(kx - slot.x) < w / 2 + apart / 2 && Math.abs(ky - slot.y) < apart)) continue;
        const box: Box = [slot.x - w / 2, slot.y - h / 2, slot.x + w / 2, slot.y + h / 2];
        if (boxRelation(box, symbol.rings, bbox) !== 'inside') continue;
        const shift = Math.hypot(slot.x - x, slot.y - y) / s.unit;
        const far = shift <= POLYGON_FAR_SHIFT ? shift : POLYGON_FAR_SHIFT + (shift - POLYGON_FAR_SHIFT) / 10;
        // A box that grazes the outline reads as squeezed.
        const tight = slot.clearance < s.unit / 4 ? 0.25 : 0;
        out.push(makeCandidate(box, INSIDE_COST + POLYGON_SHIFT_COST * far + tight, 'center', 0, 'middle', 'middle', null));
        kept.push([slot.x, slot.y]);
        added++;
      }
      out.push(...overflows);
    }
  } else if (symbol?.type === 'area') {
    const halfDiagonal = Math.hypot(w / 2, h / 2);
    const overflow = symbol.inscribedRadius > 0 ? Math.min(1, Math.max(0, halfDiagonal / symbol.inscribedRadius - 1)) : 1;
    out.push(makeCandidate([x - w / 2, y - h / 2, x + w / 2, y + h / 2], s.areaOverflowCost * overflow, 'center', 0, 'middle', 'middle', null));
  } else if (s.inside && symbol) {
    const fits =
      symbol.type === 'circle' ? Math.hypot(w / 2, h / 2) <= symbol.radius : w <= symbol.width && h <= symbol.height;
    if (fits) out.push(makeCandidate([x - w / 2, y - h / 2, x + w / 2, y + h / 2], INSIDE_COST, 'inside', 0, 'middle', 'middle', null));
  }

  const rings = label.leader === false ? [0] : [0, ...s.rings];
  for (let ring = 0; ring < rings.length; ring++) {
    for (let p = 0; p < s.positions.length; p++) {
      const position = s.positions[p];
      const [dx, dy] = DIRECTIONS[position];
      const k = dx !== 0 && dy !== 0 ? Math.SQRT1_2 : 1;
      const reach = s.gap + rings[ring];
      let px: number;
      let py: number;
      if (symbol?.type === 'rect') {
        px = x + dx * (symbol.width / 2 + reach * k);
        py = y + dy * (symbol.height / 2 + reach * k);
      } else {
        const r = symbol ? symbolExtent(symbol, dx * k, dy * k, [x, y]) : 0;
        px = x + dx * (r + reach) * k;
        py = y + dy * (r + reach) * k;
      }
      const x0 = dx > 0 ? px : dx < 0 ? px - w : px - w / 2;
      const y0 = dy > 0 ? py : dy < 0 ? py - h : py - h / 2;
      const box: Box = [x0, y0, x0 + w, y0 + h];
      const textAnchor = flushAlignment([x, y], box);
      const baseline = dy > 0 ? 'top' : dy < 0 ? 'bottom' : 'middle';
      const rank = symbol?.type === 'area' || symbol?.type === 'polygon' ? p + 1 : p;
      if (ring === 0) {
        // Next to an area, a name reads as its neighbour's as well: a short leader into it tells which.
        const tick = symbol?.type === 'polygon' && rings.length > 1 ? leaderGeometry({ anchor: [x, y], symbol, box, style: s.leaderStyle, polygonInset: s.unit }) : null;
        if (tick) out.push(makeCandidate(box, rank + TICK_COST, position, 0, textAnchor, baseline, tick));
        const bare = makeCandidate(box, rank + (tick ? TICK_COST + NO_TICK_COST : 0), position, 0, textAnchor, baseline, null);
        // The gap between a name and its symbol ties them: no other leader may run through it.
        if (symbol?.type !== 'polygon') {
          // The point of the symbol's edge facing the label: back from the box by the gap.
          const ex = px - dx * s.gap * k;
          const ey = py - dy * s.gap * k;
          bare.tie = [Math.min(box[0], ex), Math.min(box[1], ey), Math.max(box[2], ex), Math.max(box[3], ey)];
        }
        out.push(bare);
        continue;
      }
      const leader = leaderGeometry({ anchor: [x, y], symbol, box, style: s.leaderStyle, symbolGap: s.symbolGap, minGap: s.minGap, polygonInset: s.unit });
      if (!leader) continue;
      let length = 0;
      for (let i = 1; i < leader.length; i++) length += Math.hypot(leader[i][0] - leader[i - 1][0], leader[i][1] - leader[i - 1][1]);
      // Into a polygon, only the length out of it costs.
      if (symbol?.type === 'polygon') {
        const [ax, ay] = leader[0];
        const [bx, by] = leader[1];
        const d = Math.hypot(bx - ax, by - ay);
        if (d > 0) length -= Math.min(d, symbolExtent(symbol, (bx - ax) / d, (by - ay) / d, [ax, ay]));
      }
      const cost = rank + s.leaderBaseCost + (s.leaderLengthCost * length) / s.unit;
      out.push(makeCandidate(box, cost, position, ring, textAnchor, baseline, leader));
    }
  }
  return out;
}

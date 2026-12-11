import { buildCandidates, DEFAULT_POSITIONS, makeCandidate, type Candidate, type CandidateSettings } from './candidates.ts';
import { boxesOverlap, segmentHitsBox, segmentsCross } from './geometry.ts';
import { Features } from './features.ts';
import { Grid } from './grid.ts';
import { flushAlignment, leaderGeometry, symbolExtent } from './leader.ts';
import { ObstacleRaster } from './obstacles.ts';
import { boxRelation, boxRingsDistance, pointInRings, ringBox, ringsBox } from './polygon.ts';
import type { Box, GroupInput, LabelInput, LabelMode, LabelSymbol, PlaceOptions, PlacedGroup, PlacedLabel, PlacementResult, Point } from './types.ts';

const MODE_RANK: Record<LabelMode, number> = { pinned: 0, required: 1, optional: 2 };
const MAX_RASTER_CELLS = 4_000_000;
const CHAIN_MAX_EJECT = 2;
/** Weight of a box over a neighbouring polygon, in ambiguity costs: named inside, or its name out of it. */
const NAMED_NEIGHBOUR = 2;
const EMPTY_NEIGHBOUR = 0.5;
/** Cost of a leader running into another polygon, in ambiguity costs, for each one. */
const CROSSED_AREA = 0.5;
/** Closest two leaders may run alongside each other, in label heights. */
const LEADER_GAP = 0.4;
const CHAIN_DEPTH = 1;
/** Named anchors closer than this many label heights belong to the same cluster when aligning. */
const ALIGN_REACH = 4;
/** Labels a group's block may push aside. */
const GROUP_MAX_EJECT = 6;
/** Extra leader rings, in label heights beyond the farther one, a required label tries before it overlaps. */
const REACH = [2, 4, 7, 11];
/** Labels a cluster needs to be set in columns, and at most in one column. */
const ALIGN_MIN = 3;
const ALIGN_MAX = 10;
/** Steps of one label height away from the cluster tried for its column. */
/** Distances tried for a column beyond the cluster, in label heights. */
const COLUMN_STEPS = [0, 1, 2, 3, 4, 6, 8, 11, 15, 20];
/** Work the columns may spend, per label shown: deterministic, like the optimizer's budget. */
const ALIGN_WORK = 1000;
/** Longest leader into a column, in label heights. */
const COLUMN_LEADER = 12;
/** Labels a column may hold, with those it takes along. */
const COLUMN_MAX = 20;

/** Where a column goes beside its cluster: a column on the right or left, rows above or below. */
type Side = 'right' | 'left' | 'above' | 'below';
const SIGN: Record<Side, 1 | -1> = { right: 1, left: -1, above: -1, below: 1 };
const isRows = (side: Side) => side === 'above' || side === 'below';

/**
 * A group's block as a label of its own: centered on the extent of its members, symbols
 * included, with that extent as its symbol, so that its candidates go around it.
 */
function groupLabel(labels: LabelInput[], g: GroupInput, members: number[]): LabelInput {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const m of members) {
    const l = labels[m];
    const s = l.symbol;
    const [hw, hh] = s?.type === 'circle' ? [s.radius, s.radius] : s?.type === 'rect' ? [s.width / 2, s.height / 2] : [0, 0];
    x0 = Math.min(x0, l.x - hw);
    y0 = Math.min(y0, l.y - hh);
    x1 = Math.max(x1, l.x + hw);
    y1 = Math.max(y1, l.y + hh);
  }
  if (!members.length) [x0, y0, x1, y1] = [0, 0, 0, 0];
  return {
    id: g.id,
    x: (x0 + x1) / 2,
    y: (y0 + y1) / 2,
    width: members.length ? g.width : 0,
    height: members.length ? g.height : 0,
    layouts: g.layouts,
    symbol: { type: 'rect', width: x1 - x0, height: y1 - y0 },
    priority: g.priority ?? Math.max(...members.map((m) => labels[m].priority ?? 0)),
    leader: g.leader
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 1;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1] || 1;
}

const STACKED = new Set(['column', 'margin', 'dodge']);

/**
 * Whether two candidates clash: boxes, or a leader and a box, closer than `spacing` (except two
 * stacked ones, set in columns or rows on purpose), or crossing leaders.
 */
/** Distance from (px, py) to the segment a–b. */
function segmentDistance(px: number, py: number, [ax, ay]: Point, [bx, by]: Point): number {
  const ex = bx - ax;
  const ey = by - ay;
  const l2 = ex * ex + ey * ey;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * ex + (py - ay) * ey) / l2)) : 0;
  return Math.hypot(ax + t * ex - px, ay + t * ey - py);
}

/**
 * Whether two leaders run closer than `gap`, their first `gap` aside (anchors may be close):
 * side by side, they read as one line, or as each other's.
 */
function leadersAlong(a: Point[], b: Point[], gap: number): boolean {
  for (let i = 1; i < a.length; i++) {
    const [ax, ay] = a[i - 1];
    const len = Math.hypot(a[i][0] - ax, a[i][1] - ay);
    const steps = Math.ceil(len / (gap / 2));
    for (let k = 0; k <= steps; k++) {
      const t = steps ? k / steps : 0;
      const x = ax + t * (a[i][0] - ax);
      const y = ay + t * (a[i][1] - ay);
      if (i === 1 && Math.hypot(x - a[0][0], y - a[0][1]) < gap) continue;
      for (let j = 1; j < b.length; j++)
        if (segmentDistance(x, y, b[j - 1], b[j]) < gap && Math.hypot(x - b[0][0], y - b[0][1]) >= gap) return true;
    }
  }
  return false;
}

function candidatesConflict(a: Candidate, b: Candidate, spacing = 0, leaderGap = 0): boolean {
  const sp = spacing > 0 && !(STACKED.has(a.placement) && STACKED.has(b.placement)) ? spacing : 0;
  if (boxesOverlap(a.x0 - sp, a.y0 - sp, a.x1 + sp, a.y1 + sp, b.x0, b.y0, b.x1, b.y1)) return true;
  if (a.leader && (leaderHitsBox(a.leader, b, sp) || (b.tie && leaderHitsRect(a.leader, b.tie)))) return true;
  if (b.leader && (leaderHitsBox(b.leader, a, sp) || (a.tie && leaderHitsRect(b.leader, a.tie)))) return true;
  if (a.leader && b.leader) {
    for (let i = 1; i < a.leader.length; i++)
      for (let j = 1; j < b.leader.length; j++) {
        const [p, q] = [a.leader[i - 1], a.leader[i]];
        const [r, s] = [b.leader[j - 1], b.leader[j]];
        if (segmentsCross(p[0], p[1], q[0], q[1], r[0], r[1], s[0], s[1])) return true;
      }
    // Stacked labels' leaders run side by side by design, in order.
    if (leaderGap > 0 && !(STACKED.has(a.placement) && STACKED.has(b.placement)) && leadersAlong(a.leader, b.leader, leaderGap)) return true;
  }
  return false;
}

/** Area of the box outside the bounds. */
function areaOutside([x0, y0, x1, y1]: Box, [bx0, by0, bx1, by1]: Box): number {
  const w = Math.max(0, Math.min(x1, bx1) - Math.max(x0, bx0));
  const h = Math.max(0, Math.min(y1, by1) - Math.max(y0, by0));
  return (x1 - x0) * (y1 - y0) - w * h;
}

function polylineLength(line: Point[] | null): number {
  let length = 0;
  for (let p = 1; p < (line?.length ?? 0); p++) length += Math.hypot(line![p][0] - line![p - 1][0], line![p][1] - line![p - 1][1]);
  return length;
}

/**
 * Centers of boxes of the given sizes along one axis, in this order, each as close to its
 * target as the others allow (isotonic regression, pool adjacent violators), `gap` apart, and
 * within the span when they fit: only the boxes in the way of an edge move away from it.
 */
function spread(targets: number[], sizes: number[], gap: number, [lo, hi]: [number, number]): number[] {
  const n = targets.length;
  // Offsets that keep the boxes apart, then pool adjacent violators on the shifted targets,
  // clamped to where the whole stack stays within the span.
  const offset = new Array<number>(n).fill(0);
  for (let k = 1; k < n; k++) offset[k] = offset[k - 1] + (sizes[k - 1] + sizes[k]) / 2 + gap;
  const min = lo + sizes[0] / 2;
  const max = hi - offset[n - 1] - sizes[n - 1] / 2;
  const blocks: { sum: number; count: number }[] = [];
  for (let k = 0; k < n; k++) {
    const t = targets[k] - offset[k];
    blocks.push({ sum: min <= max ? Math.min(max, Math.max(min, t)) : t, count: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].count > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count) {
      const b = blocks.pop()!;
      blocks[blocks.length - 1].sum += b.sum;
      blocks[blocks.length - 1].count += b.count;
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.count; k++) out.push(b.sum / b.count + offset[out.length]);
  const low = out[0] - sizes[0] / 2 - lo;
  const high = out[n - 1] + sizes[n - 1] / 2 - hi;
  const shift = low < 0 ? -low : high > 0 ? -Math.min(high, low) : 0;
  return out.map((v) => v + shift);
}

function leaderHitsBox(leader: Point[], c: Candidate, margin = 0): boolean {
  return leaderHitsRect(leader, [c.x0 - margin, c.y0 - margin, c.x1 + margin, c.y1 + margin]);
}

function leaderHitsRect(leader: Point[], [x0, y0, x1, y1]: Box): boolean {
  for (let i = 1; i < leader.length; i++) {
    const [p, q] = [leader[i - 1], leader[i]];
    if (segmentHitsBox(p[0], p[1], q[0], q[1], x0, y0, x1, y1)) return true;
  }
  return false;
}

/** What a candidate occupies on the grid: its box, its leader, the gap tying it to its symbol. */
function extent(c: Candidate): Box {
  const t = c.tie;
  return t ? [Math.min(c.bx0, t[0]), Math.min(c.by0, t[1]), Math.max(c.bx1, t[2]), Math.max(c.by1, t[3])] : [c.bx0, c.by0, c.bx1, c.by1];
}

export class Placer {
  readonly labels: LabelInput[];
  readonly current: (Candidate | null)[];
  /** Movable labels: candidates clear of static obstacles. Pinned labels: their single candidate. */
  private readonly feasible: Candidate[][] = [];
  /** Required labels: clean candidates on one more leader ring, tried when the others are taken. */
  private readonly farther: Candidate[][] = [];
  /** Candidates blocked by static obstacles, kept as a last resort for required labels. */
  private readonly blocked: Candidate[][] = [];
  private readonly order: number[];
  /** Position of each label in `order`. */
  private readonly rank: Int32Array;
  private readonly forced = new Set<number>();
  /** Required labels the greedy pass left without a free spot: the chains try them, `force` sets the rest. */
  private readonly pending = new Set<number>();
  /** Labels that kept their previous placement; polishing leaves them there. */
  private readonly sticky = new Set<number>();
  private readonly grid: Grid;
  private readonly stamp: Int32Array;
  private stampValue = 0;
  private journal: Map<number, Candidate | null> | null = null;
  private readonly bounds: Box;
  /** Ambiguity is costed lazily, once a label has a chance to be shown. */
  private readonly features: Features | null;
  private readonly ambiguityCost: number;
  /** Closest two leaders may run alongside each other. */
  private readonly leaderGap: number;
  private readonly ambiguityMargin: number;
  /** `ambiguity.hide`: optional labels never set next to their symbol as close to another one. */
  private readonly hideAmbiguous: boolean;
  /** Labels every spot of which next to the symbol was ambiguous, and with no leader to go on. */
  private readonly ambiguousOnly: Uint8Array;
  private readonly resolved: Uint8Array;
  private readonly polygons: Grid;
  private readonly polygonBoxes: Box[] = [];
  private readonly settings: CandidateSettings;
  private readonly unit: number;
  private readonly raster: ObstacleRaster;
  private readonly resolution: number;
  private readonly hardRects: Box[] = [];
  private readonly hardMin: number;
  private readonly softCost: number;
  /** Clear space kept between label boxes. */
  private readonly spacing: number;
  private alignStop = Infinity;
  /** Labels given by the caller; the groups' blocks follow them in `labels`. */
  private readonly count: number;
  private readonly groupInputs: GroupInput[];
  private readonly groupMembers: number[][];
  /** For each label, the group whose block names it instead, or -1. */
  private readonly absorbed: Int32Array;
  work = 0;

  constructor(input: LabelInput[], options: PlaceOptions) {
    this.count = input.length;
    this.groupInputs = options.groups ?? [];
    // Members that may be named by a block: labels with a size, neither pinned, callouts nor dodged.
    this.groupMembers = this.groupInputs.map((g) => [
      ...new Set(g.members.filter((m) => Number.isInteger(m) && m >= 0 && m < input.length && input[m].width > 0 && input[m].height > 0 && input[m].mode !== 'pinned' && !input[m].callout && !input[m].dodge))
    ]);
    const labels = (this.labels = this.groupInputs.length ? [...input, ...this.groupInputs.map((g, k) => groupLabel(input, g, this.groupMembers[k]))] : input);
    this.absorbed = new Int32Array(this.count).fill(-1);
    this.bounds = options.bounds;
    const n = labels.length;
    this.current = new Array(n).fill(null);
    this.stamp = new Int32Array(n);
    const unit = median(input.filter((l) => l.width > 0 && l.height > 0).map((l) => l.height));
    const [bx0, by0, bx1, by1] = options.bounds;
    this.grid = new Grid(bx0, by0, bx1, by1, unit * 2);

    const leader = options.leader === false ? null : (options.leader ?? {});
    const settings: CandidateSettings = (this.settings = {
      positions: options.positions ?? DEFAULT_POSITIONS,
      gap: options.gap ?? 0.2 * unit,
      inside: options.inside ?? true,
      rings: leader ? (leader.rings ?? [unit, 2 * unit]) : [],
      leaderStyle: leader?.style ?? 'octilinear',
      symbolGap: leader?.symbolGap ?? 0.25 * unit,
      minGap: leader?.minGap ?? 0.5 * unit,
      leaderBaseCost: leader?.baseCost ?? 8,
      leaderLengthCost: leader?.lengthCost ?? 2,
      areaOverflowCost: options.areaOverflowCost ?? 6,
      unit
    });
    this.unit = unit;
    this.spacing = Math.max(0, options.spacing ?? 0);

    const area = Math.max(1e-9, (bx1 - bx0) * (by1 - by0));
    const resolution = options.resolution ?? Math.min(10 / unit, Math.sqrt(MAX_RASTER_CELLS / area));
    const raster = (this.raster = new ObstacleRaster(options.bounds, resolution));
    this.resolution = resolution;
    const hardMin = (this.hardMin = options.symbolObstacles?.hardMinRadius ?? 0.25 * unit);
    this.softCost = options.symbolObstacles?.softCost ?? 6;
    const minObstacle = 0.5 / resolution;
    for (const l of input) {
      if (l.symbol?.type === 'circle' && l.symbol.radius > 0)
        raster.addCircle(l.x, l.y, Math.max(l.symbol.radius, minObstacle), l.symbol.radius < hardMin);
      else if (l.symbol?.type === 'rect') {
        const { width: w, height: h } = l.symbol;
        raster.addRect([l.x - w / 2, l.y - h / 2, l.x + w / 2, l.y + h / 2], Math.max(w, h) / 2 < hardMin);
      }
    }
    const hardRects = this.hardRects;
    for (const o of options.obstacles ?? []) {
      if (o.type === 'circle') raster.addCircle(o.x, o.y, o.radius, o.soft ?? false);
      else if (o.type === 'line') raster.addLine(o.points, o.soft ?? false);
      else if (o.type === 'polygon') raster.addPolygon(o.rings, o.soft ?? false, o.cost ?? 1);
      else {
        raster.addRect(o.box, o.soft ?? false);
        if (!o.soft) hardRects.push(o.box);
      }
    }
    raster.finalize();

    this.ambiguityCost = options.ambiguity?.cost ?? 6;
    this.leaderGap = LEADER_GAP * unit;
    this.ambiguityMargin = options.ambiguity?.margin ?? 0.5 * unit;
    this.hideAmbiguous = options.ambiguity?.hide ?? false;
    // Symbols, for the ambiguity of a name and for leaders that graze them.
    this.features = new Features(input, options.bounds, unit * 2);
    this.resolved = new Uint8Array(n);
    this.ambiguousOnly = new Uint8Array(n);
    // A block names several features: no ambiguity with any of them.
    this.resolved.fill(1, this.count);
    // Polygons, for a label next to its own one: it must not land in another.
    this.polygons = new Grid(bx0, by0, bx1, by1, unit * 4);
    input.forEach((l, k) => {
      if (l.symbol?.type !== 'polygon') return;
      const b = (this.polygonBoxes[k] = ringsBox(l.symbol.rings));
      this.polygons.insert(k, b[0], b[1], b[2], b[3]);
    });

    for (let i = 0; i < n; i++) {
      const l = labels[i];
      if (!(l.width > 0 && l.height > 0)) {
        this.feasible.push([]);
        this.farther.push([]);
        this.blocked.push([]);
        continue;
      }
      if (l.callout || l.dodge) {
        // Set once every callout, or every dodged label, is known, below.
        this.feasible.push([]);
        this.farther.push([]);
        this.blocked.push([]);
        continue;
      }
      if (l.mode === 'pinned') {
        const [ox, oy] = l.offset ?? [0, 0];
        const cx = l.x + ox;
        const cy = l.y + oy;
        const box: Box = [cx - l.width / 2, cy - l.height / 2, cx + l.width / 2, cy + l.height / 2];
        const lead = leader
          ? leaderGeometry({ anchor: [l.x, l.y], symbol: l.symbol, box, style: settings.leaderStyle, symbolGap: settings.symbolGap, minGap: settings.minGap, polygonInset: unit })
          : null;
        this.feasible.push([makeCandidate(box, 0, 'pinned', 0, flushAlignment([l.x, l.y], box), 'middle', lead)]);
        this.farther.push([]);
        this.blocked.push([]);
        continue;
      }
      // A polygon label reaches farther, out to sea or into an area left unnamed, rather than over a neighbour's name.
      const reach = l.symbol?.type === 'polygon' && settings.rings.length ? [...settings.rings, Math.max(...settings.rings) + unit, Math.max(...settings.rings) + 2 * unit] : settings.rings;
      const rings = l.mode === 'required' && reach.length ? [...reach, Math.max(...reach) + unit] : reach;
      const ok: Candidate[] = [];
      const far: Candidate[] = [];
      const ko: Candidate[] = [];
      // A block goes around its members, never over them.
      for (const c of buildCandidates(l, { ...settings, rings, inside: settings.inside && !this.isGroup(i) })) (this.classify(i, c) ? ko : c.ring > reach.length ? far : ok).push(c);
      ok.sort((a, b) => a.cost - b.cost);
      far.sort((a, b) => a.cost - b.cost);
      this.feasible.push(ok);
      this.farther.push(far);
      this.blocked.push(ko);
    }

    this.placeCallouts();
    this.placeDodged(leader !== null);

    const modeRank = (i: number) => (this.isGroup(i) ? 3 : labels[i].callout || labels[i].dodge ? 0 : MODE_RANK[labels[i].mode ?? 'optional']);
    this.order = labels
      .map((_, i) => i)
      .sort(
        (a, b) =>
          modeRank(a) - modeRank(b) ||
          (labels[b].priority ?? 0) - (labels[a].priority ?? 0) ||
          a - b
      );
    this.rank = new Int32Array(n);
    this.order.forEach((i, r) => (this.rank[i] = r));
  }

  /**
   * Check a candidate against the static obstacles and the bounds, and add their soft costs.
   * Returns whether it is blocked; a blocked candidate gets its hard coverage in `c.hard`. With
   * `leaderOverSymbols`, a leader across a hard symbol only pays, like across a soft one.
   */
  private classify(i: number, c: Candidate, leaderOverSymbols = false): boolean {
    const { raster, unit, softCost } = this;
    const l = this.labels[i];
    const [bx0, by0, bx1, by1] = this.bounds;
    const box: Box = [c.x0, c.y0, c.x1, c.y1];
    const outside = c.bx0 < bx0 || c.by0 < by0 || c.bx1 > bx1 || c.by1 > by1;
    const own = c.placement === 'inside' && this.ownHardCoverage(l, this.hardMin) ? raster.cellCount(box) : 0;
    const coverage = raster.hardCoverage(box) - own;
    const lines = raster.lineCoverage(box);
    // Wholly inside its polygon (the inside candidates are), or wholly outside, and then, unless
    // a leader names it, out of the other polygons.
    const astride =
      l.symbol?.type === 'polygon' &&
      c.placement !== 'center' &&
      (boxRelation(box, l.symbol.rings, this.polygonBoxes[i]) !== 'outside' || (c.ring === 0 && this.inOtherPolygon(i, box))) ||
      // Over its outline, only onto neighbours: never across a coastline.
      (c.overflow > 0 && this.overSea(i, box));
    let crossed = 0;
    let softCrossed = 0;
    for (let k = 1; k < (c.leader?.length ?? 0); k++) {
      crossed += raster.coveredLength(...c.leader![k - 1], ...c.leader![k]);
      softCrossed += raster.coveredLength(...c.leader![k - 1], ...c.leader![k], true);
    }
    // A leader that grazes another hard symbol seems to point at it: like one across it.
    const grazed = !!c.leader && c.ring > 0 && this.grazes(i, c.leader);
    const hit =
      this.hardRects.some((r) => boxesOverlap(c.x0, c.y0, c.x1, c.y1, r[0], r[1], r[2], r[3])) ||
      coverage > 0 ||
      ((crossed > 0 || grazed) && !leaderOverSymbols) ||
      lines > 0 ||
      astride;
    // A leader over a symbol, or a soft line under a box, counts as a strip one label height wide.
    const over = leaderOverSymbols ? crossed : 0;
    if (softCost > 0) c.cost += (softCost * (raster.softArea(box) + (softCrossed + over + raster.softLineLength(box)) * unit)) / (unit * unit);
    c.cost += raster.polygonCost(box);
    if (!outside && !hit) return false;
    const area = (c.x1 - c.x0) * (c.y1 - c.y0);
    c.hard = (coverage + lines) / (this.resolution * this.resolution) + crossed * unit + areaOutside(box, this.bounds) + (astride ? area / 2 : 0) + (grazed ? (unit * unit) / 4 : 0);
    return true;
  }

  /** Whether a leader of label i passes closer than the leader gap to another hard symbol. */
  private grazes(i: number, leader: Point[]): boolean {
    for (let k = 1; k < leader.length; k++)
      if (this.features?.grazes(i, leader[k - 1], leader[k], this.settings.symbolGap, this.hardMin)) return true;
    return false;
  }

  /**
   * Callouts go in a column along the left or right edge of the bounds, or in a row along the
   * top or bottom edge, in the order of their anchors as far as their leaders allow: a leg
   * across from the label, then one along the edge to the symbol (boundary labeling).
   */
  private placeCallouts(): void {
    const s = this.settings;
    const [bx0, by0, bx1, by1] = this.bounds;
    const callouts = this.labels.map((_, i) => i).filter((i) => this.labels[i].callout && this.labels[i].width > 0 && this.labels[i].height > 0);
    for (const side of [-1, 1] as const) {
      const group = callouts.filter((i) => {
        const c = this.labels[i].callout;
        return c === 'left' ? side < 0 : c === 'right' ? side > 0 : c === true && (this.labels[i].x < (bx0 + bx1) / 2) === side < 0;
      });
      if (!group.length) continue;
      const width = Math.max(...group.map((i) => this.labels[i].width));
      const column = side < 0 ? bx0 + width : bx1 - width;
      const [order, cands] = this.untangle(
        group.slice().sort((a, b) => this.labels[a].y - this.labels[b].y || a - b),
        (o) => this.stack(o, side, column, s.gap, [by0, by1], 'margin', (i, box) => this.calloutLeader(i, box, side))
      );
      order.forEach((i, k) => (this.feasible[i] = [cands[k]]));
    }
    for (const side of [-1, 1] as const) {
      const group = callouts.filter((i) => this.labels[i].callout === (side < 0 ? 'top' : 'bottom'));
      if (!group.length) continue;
      const height = Math.max(...group.map((i) => this.labels[i].height));
      const row = side < 0 ? by0 + height : by1 - height;
      const [order, cands] = this.untangle(
        group.slice().sort((a, b) => this.labels[a].x - this.labels[b].x || a - b),
        (o) => this.stackRow(o, side, row, s.gap, [bx0, bx1], (i, box) => this.rowCalloutLeader(i, box, side))
      );
      order.forEach((i, k) => (this.feasible[i] = [cands[k]]));
    }
  }

  /**
   * Dodged labels are set beside their anchor, those whose boxes share some width in one stack,
   * each as close to the height of its anchor as the others allow. A stack too tall for the
   * bounds sheds its optional labels, lowest priority first. When an anchor no longer faces its
   * label, the whole stack moves one label height away, to leave room for straight leaders.
   */
  private placeDodged(leaders: boolean): void {
    const s = this.settings;
    const [, by0, , by1] = this.bounds;
    const dodged = this.labels.map((_, i) => i).filter((i) => this.labels[i].dodge && this.labels[i].width > 0 && this.labels[i].height > 0);
    for (const side of [-1, 1] as const) {
      const near = (i: number) => {
        const l = this.labels[i];
        return l.x + side * (symbolExtent(l.symbol, side, 0, [l.x, l.y]) + s.gap);
      };
      const span = (i: number): [number, number] => (side > 0 ? [near(i), near(i) + this.labels[i].width] : [near(i) - this.labels[i].width, near(i)]);
      const group = dodged.filter((i) => this.labels[i].dodge === (side < 0 ? 'left' : 'right')).sort((a, b) => span(a)[0] - span(b)[0] || a - b);
      // Stacks: labels whose spans overlap, through others.
      const stacks: number[][] = [];
      let end = -Infinity;
      for (const i of group) {
        if (span(i)[0] < end) stacks[stacks.length - 1].push(i);
        else stacks.push([i]);
        end = Math.max(end, span(i)[1]);
      }
      for (const stack of stacks) {
        const order = stack.sort((a, b) => this.labels[a].y - this.labels[b].y || a - b);
        const height = () => order.reduce((sum, i) => sum + this.labels[i].height, 0) + s.gap * (order.length - 1);
        while (height() > by1 - by0) {
          const optional = order.filter((i) => this.mode(i) === 'optional');
          if (!optional.length) break;
          const drop = optional.reduce((a, b) => (this.priority(b) < this.priority(a) || (this.priority(b) === this.priority(a) && b > a) ? b : a));
          order.splice(order.indexOf(drop), 1);
        }
        this.work += order.length;
        const ys = spread(
          order.map((i) => this.labels[i].y),
          order.map((i) => this.labels[i].height),
          s.gap,
          [by0, by1]
        );
        const led = (k: number) => leaders && this.labels[order[k]].leader !== false && Math.abs(ys[k] - this.labels[order[k]].y) > this.labels[order[k]].height / 2;
        const room = order.some((_, k) => led(k)) ? this.unit : 0;
        order.forEach((i, k) => {
          const l = this.labels[i];
          const [x0, x1] = span(i);
          const box: Box = [x0 + side * room, ys[k] - l.height / 2, x1 + side * room, ys[k] + l.height / 2];
          const lead: Point[] | null = led(k)
            ? [
                [l.x + side * (symbolExtent(l.symbol, side, 0, [l.x, l.y]) + s.symbolGap), l.y],
                [side > 0 ? box[0] : box[2], ys[k]]
              ]
            : null;
          this.feasible[i] = [makeCandidate(box, 0, 'dodge', lead ? 1 : 0, side > 0 ? 'start' : 'end', 'middle', lead)];
        });
      }
    }
  }

  /** Swap neighbours of a stack whose leaders cross, as long as that helps. */
  private untangle(order: number[], build: (order: number[]) => Candidate[]): [number[], Candidate[]] {
    let cands = build(order);
    for (let pass = 0; pass < order.length; pass++) {
      let swapped = false;
      for (let k = 1; k < order.length; k++) {
        if (!candidatesConflict(cands[k - 1], cands[k])) continue;
        const next = order.slice();
        [next[k - 1], next[k]] = [next[k], next[k - 1]];
        const tried = build(next);
        if (candidatesConflict(tried[k - 1], tried[k])) continue;
        [order, cands, swapped] = [next, tried, true];
      }
      if (!swapped) break;
    }
    return [order, cands];
  }

  /**
   * Candidates for labels stacked in a column, in this order, each as close to the height of
   * its anchor as the others allow (isotonic regression), flushed against `column`: right of
   * it when `side` is 1, left of it when -1.
   */
  private stack(
    order: number[],
    side: 1 | -1,
    column: number,
    gap: number,
    [top, bottom]: [number, number],
    placement: 'column' | 'margin',
    leader: (i: number, box: Box) => Point[] | null,
    sizes?: [number, number][]
  ): Candidate[] {
    const size = (k: number) => sizes?.[k] ?? [this.labels[order[k]].width, this.labels[order[k]].height];
    this.work += order.length;
    const ys = spread(
      order.map((i) => this.labels[i].y),
      order.map((_, k) => size(k)[1]),
      gap,
      [top, bottom]
    );
    return order.map((i, k) => {
      const [w, h] = size(k);
      const y = ys[k];
      const box: Box = side > 0 ? [column, y - h / 2, column + w, y + h / 2] : [column - w, y - h / 2, column, y + h / 2];
      const lead = leader(i, box);
      return makeCandidate(box, this.settings.leaderBaseCost + (this.settings.leaderLengthCost * polylineLength(lead)) / this.unit, placement, 1, side > 0 ? 'start' : 'end', 'middle', lead);
    });
  }

  /**
   * Candidates for labels set in a row, in this order, each centered as close to its anchor as
   * the others allow, flushed against `row`: below it when `side` is 1, above it when -1.
   */
  private stackRow(order: number[], side: 1 | -1, row: number, gap: number, span: [number, number], leader: (i: number, box: Box) => Point[] | null): Candidate[] {
    this.work += order.length;
    const xs = spread(
      order.map((i) => this.labels[i].x),
      order.map((i) => this.labels[i].width),
      gap,
      span
    );
    return order.map((i, k) => {
      const { width: w, height: h } = this.labels[i];
      const box: Box = side > 0 ? [xs[k] - w / 2, row, xs[k] + w / 2, row + h] : [xs[k] - w / 2, row - h, xs[k] + w / 2, row];
      const lead = leader(i, box);
      return makeCandidate(box, this.settings.leaderBaseCost + (this.settings.leaderLengthCost * polylineLength(lead)) / this.unit, 'margin', 1, 'middle', side > 0 ? 'top' : 'bottom', lead);
    });
  }

  /** Orthogonal leader of a callout in a row: vertical from the label, then horizontal to the symbol. */
  private rowCalloutLeader(i: number, box: Box, side: 1 | -1): Point[] | null {
    const l = this.labels[i];
    const { symbolGap } = this.settings;
    const buffered = (e: number) => (e > 0 ? e + symbolGap : 0);
    const px = (box[0] + box[2]) / 2;
    const py = side < 0 ? box[3] : box[1];
    // An anchor in the row itself: across to the nearer end of the label, or none over it.
    if (side < 0 ? l.y < py : l.y > py) {
      if (l.x >= box[0] && l.x <= box[2]) return null;
      const end = l.x < box[0] ? box[0] : box[2];
      const dir = Math.sign(end - l.x);
      return [[l.x + dir * buffered(symbolExtent(l.symbol, dir, 0, [l.x, l.y])), l.y], [end, l.y]];
    }
    const dx = px - l.x;
    // Towards the label, the column may meet the symbol straight away.
    const e = buffered(symbolExtent(l.symbol, 0, side, [l.x, l.y]));
    if (Math.abs(dx) < e) {
      const from = l.y + side * Math.sqrt(e * e - dx * dx);
      // The symbol reaches the label: nothing to join.
      return side * (py - from) > 0 ? [[px, from], [px, py]] : null;
    }
    if (Math.abs(py - l.y) < 1e-9) return [[l.x + Math.sign(dx) * buffered(symbolExtent(l.symbol, Math.sign(dx), 0, [l.x, l.y])), l.y], [px, py]];
    const start: Point = [l.x + Math.sign(dx) * buffered(symbolExtent(l.symbol, Math.sign(dx), 0, [l.x, l.y])), l.y];
    return [start, [px, l.y], [px, py]];
  }

  /** Orthogonal leader of a callout: horizontal from the label, then vertical to the symbol. */
  private calloutLeader(i: number, box: Box, side: 1 | -1): Point[] | null {
    const l = this.labels[i];
    const { symbolGap } = this.settings;
    const buffered = (e: number) => (e > 0 ? e + symbolGap : 0);
    const py = (box[1] + box[3]) / 2;
    const px = side < 0 ? box[2] : box[0];
    // An anchor in the column itself: up or down to the nearer edge of the label, or none over it.
    if (side < 0 ? l.x < px : l.x > px) {
      if (l.y >= box[1] && l.y <= box[3]) return null;
      const edge = l.y < box[1] ? box[1] : box[3];
      const dir = Math.sign(edge - l.y);
      return [[l.x, l.y + dir * buffered(symbolExtent(l.symbol, 0, dir, [l.x, l.y]))], [l.x, edge]];
    }
    const dy = py - l.y;
    // Towards the label, the row may meet the symbol straight away.
    const e = buffered(symbolExtent(l.symbol, side, 0, [l.x, l.y]));
    if (Math.abs(dy) < e) {
      const from = l.x + side * Math.sqrt(e * e - dy * dy);
      return side * (px - from) > 0 ? [[from, py], [px, py]] : null;
    }
    if (Math.abs(px - l.x) < 1e-9) return [[l.x, l.y + Math.sign(dy) * buffered(symbolExtent(l.symbol, 0, Math.sign(dy), [l.x, l.y]))], [px, py]];
    const start: Point = [l.x, l.y + Math.sign(dy) * buffered(symbolExtent(l.symbol, 0, Math.sign(dy), [l.x, l.y]))];
    return [start, [l.x, py], [px, py]];
  }

  private ownHardCoverage(l: LabelInput, hardMin: number): boolean {
    return l.symbol?.type === 'circle' ? l.symbol.radius >= hardMin : l.symbol?.type === 'rect' ? Math.max(l.symbol.width, l.symbol.height) / 2 >= hardMin : false;
  }

  /** Add the ambiguity cost to the candidates next to the symbol, once, and sort them again. */
  private resolve(i: number): Candidate[] {
    let list = this.feasible[i];
    if (!this.features || (this.ambiguityCost <= 0 && !this.hideAmbiguous) || this.resolved[i]) return list;
    this.resolved[i] = 1;
    const symbol = this.labels[i].symbol;
    if (symbol?.type === 'area' || this.fixed(i)) return list;
    // A point's name as close to another symbol as to its own names either: hidden rather, if asked.
    const hide = this.hideAmbiguous && this.mode(i) === 'optional' && symbol?.type !== 'polygon';
    let dropped = 0;
    for (const c of list) {
      if (c.leader || c.placement === 'inside' || c.placement === 'center') continue;
      const box: Box = [c.x0, c.y0, c.x1, c.y1];
      const own = symbol?.type === 'polygon' ? boxRingsDistance(box, symbol.rings) : undefined;
      let ambiguity = this.features.ambiguity(i, box, this.ambiguityMargin, own, hide);
      if (own !== undefined && ambiguity < 1) ambiguity = Math.max(ambiguity, this.outlineAmbiguity(i, box, own));
      if (hide && ambiguity >= 1) {
        c.cost = Infinity;
        dropped++;
      } else c.cost += this.ambiguityCost * ambiguity;
    }
    if (dropped) {
      list = this.feasible[i] = list.filter((c) => c.cost < Infinity);
      if (!list.length && !this.farther[i].length) this.ambiguousOnly[i] = 1;
    }
    list.sort((a, b) => a.cost - b.cost);
    return list;
  }

  /**
   * A leader names its polygon, but the label is still better out of the others, and most of
   * all out of those whose own name is inside them: two names in one area read as the wrong
   * one. Costed once the areas have taken their spots inside, by the share of the box over each.
   */
  private costNeighbours(): void {
    for (let i = 0; i < this.labels.length; i++) {
      if (this.labels[i].symbol?.type !== 'polygon' || this.fixed(i)) continue;
      for (const list of [this.feasible[i], this.farther[i], this.blocked[i]]) {
        for (const c of list)
          if (c.leader) c.cost += this.ambiguityCost * (this.neighbourShare(i, [c.x0, c.y0, c.x1, c.y1]) + CROSSED_AREA * this.areasCrossed(i, c));
          else if (c.overflow) c.cost += this.ambiguityCost * this.neighbourShare(i, [c.x0, c.y0, c.x1, c.y1]);
        list.sort((a, b) => a.cost - b.cost);
      }
    }
  }

  /** Share of the box of polygon label i over the other polygons, weighed by whether their own name is inside. */
  private neighbourShare(i: number, box: Box): number {
    if (!this.inOtherPolygon(i, box)) return 0;
    const [x0, y0, x1, y1] = box;
    const [i0, j0, i1, j1] = this.polygons.range(x0, y0, x1, y1);
    const near = new Set<number>();
    for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) for (const k of this.polygons.cells[j * this.polygons.nx + ii]) if (k !== i) near.add(k);
    let share = 0;
    for (let a = 0; a < 5; a++)
      for (let b = 0; b < 3; b++) {
        const x = x0 + ((a + 0.5) / 5) * (x1 - x0);
        const y = y0 + ((b + 0.5) / 3) * (y1 - y0);
        for (const k of near) {
          const s = this.labels[k].symbol;
          const pb = this.polygonBoxes[k];
          if (s?.type !== 'polygon' || x < pb[0] || x > pb[2] || y < pb[1] || y > pb[3] || !pointInRings(x, y, s.rings)) continue;
          share += (this.current[k]?.placement === 'center' ? NAMED_NEIGHBOUR : EMPTY_NEIGHBOUR) / 15;
          break;
        }
      }
    // Across a corner of a neighbour, still a little.
    return Math.max(0.25, share);
  }

  /** How many other polygons the leader of polygon label i runs across, the box's own aside: the share costs those. */
  private areasCrossed(i: number, c: Candidate): number {
    const leader = c.leader;
    if (!leader) return 0;
    const box: Box = [c.x0, c.y0, c.x1, c.y1];
    const crossed = new Set<number>();
    for (let s = 1; s < leader.length; s++) {
      const [ax, ay] = leader[s - 1];
      const [bx, by] = leader[s];
      const [i0, j0, i1, j1] = this.polygons.range(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
      for (let j = j0; j <= j1; j++)
        for (let ii = i0; ii <= i1; ii++)
          for (const k of this.polygons.cells[j * this.polygons.nx + ii]) {
            const sym = this.labels[k].symbol;
            if (k === i || crossed.has(k) || sym?.type !== 'polygon') continue;
            const [x0, y0, x1, y1] = this.polygonBoxes[k];
            if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) continue;
            const across = sym.rings.some((r) => {
              const [rx0, ry0, rx1, ry1] = ringBox(r);
              if (Math.max(ax, bx) < rx0 || Math.min(ax, bx) > rx1 || Math.max(ay, by) < ry0 || Math.min(ay, by) > ry1) return false;
              return r.some((p, e) => segmentsCross(ax, ay, bx, by, ...r[e === 0 ? r.length - 1 : e - 1], ...p));
            });
            if (across && boxRelation(box, sym.rings, this.polygonBoxes[k]) === 'outside') crossed.add(k);
          }
    }
    return crossed.size;
  }

  /**
   * Out of its polygon, from 0, every other polygon at least the ambiguity margin farther from
   * the box than its own, to 1, one as close: at sea, a name off the border of two areas, or
   * off its neighbour's coast, names either.
   */
  private outlineAmbiguity(i: number, box: Box, own: number): number {
    const margin = this.ambiguityMargin;
    const reach = own + margin;
    const [i0, j0, i1, j1] = this.polygons.range(box[0] - reach, box[1] - reach, box[2] + reach, box[3] + reach);
    const seen = new Set<number>();
    let worst = 0;
    for (let j = j0; j <= j1; j++)
      for (let ii = i0; ii <= i1; ii++)
        for (const k of this.polygons.cells[j * this.polygons.nx + ii]) {
          if (k === i || seen.has(k)) continue;
          seen.add(k);
          const s = this.labels[k].symbol;
          if (s?.type !== 'polygon') continue;
          const [x0, y0, x1, y1] = this.polygonBoxes[k];
          if (Math.hypot(Math.max(0, x0 - box[2], box[0] - x1), Math.max(0, y0 - box[3], box[1] - y1)) >= reach) continue;
          const d = boxRingsDistance(box, s.rings);
          if (d >= reach) continue;
          if (margin <= 0 || d <= own) return 1;
          worst = Math.max(worst, (reach - d) / margin);
        }
    return worst;
  }

  /** Whether placed polygon label i lies wholly in its own area, from which no chain ejects it. */
  private inOwnArea(i: number): boolean {
    const c = this.current[i]!;
    return c.placement === 'center' && !c.overflow && this.labels[i].symbol?.type === 'polygon';
  }

  /** Whether a point of the box out of polygon i's own outline is in no other polygon either. */
  private overSea(i: number, [x0, y0, x1, y1]: Box): boolean {
    const own = this.labels[i].symbol as Extract<LabelSymbol, { type: 'polygon' }>;
    const [i0, j0, i1, j1] = this.polygons.range(x0, y0, x1, y1);
    const near = new Set<number>();
    for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) for (const k of this.polygons.cells[j * this.polygons.nx + ii]) if (k !== i) near.add(k);
    for (let a = 0; a < 5; a++)
      for (let b = 0; b < 3; b++) {
        const x = x0 + ((a + 0.5) / 5) * (x1 - x0);
        const y = y0 + ((b + 0.5) / 3) * (y1 - y0);
        if (pointInRings(x, y, own.rings)) continue;
        let land = false;
        for (const k of near) {
          const s = this.labels[k].symbol;
          const pb = this.polygonBoxes[k];
          if (s?.type === 'polygon' && x >= pb[0] && x <= pb[2] && y >= pb[1] && y <= pb[3] && pointInRings(x, y, s.rings)) {
            land = true;
            break;
          }
        }
        if (!land) return true;
      }
    return false;
  }

  /** Whether the box of polygon label i lies in, or across, another label's polygon. */
  private inOtherPolygon(i: number, box: Box): boolean {
    const [i0, j0, i1, j1] = this.polygons.range(box[0], box[1], box[2], box[3]);
    for (let j = j0; j <= j1; j++)
      for (let ii = i0; ii <= i1; ii++)
        for (const k of this.polygons.cells[j * this.polygons.nx + ii]) {
          const s = this.labels[k].symbol;
          if (k !== i && s?.type === 'polygon' && boxRelation(box, s.rings, this.polygonBoxes[k]) !== 'outside') return true;
        }
    return false;
  }

  /** Whether label i is a group's block. */
  private isGroup(i: number): boolean {
    return i >= this.count;
  }

  private priority(i: number): number {
    return this.labels[i].priority ?? 0;
  }

  /** Pinned labels, callouts and dodged labels: placed first, where they were put, never moved. */
  private fixed(i: number): boolean {
    return this.mode(i) === 'pinned' || !!this.labels[i].callout || !!this.labels[i].dodge;
  }

  private mode(i: number): LabelMode {
    return this.labels[i].mode ?? 'optional';
  }

  /** Placed labels in conflict with candidate c of label i, up to `limit`; `spaced: false` checks overlaps only. */
  conflicts(i: number, c: Candidate, limit = Infinity, spaced = true): number[] {
    this.work++;
    const out: number[] = [];
    const s = ++this.stampValue;
    const g = this.grid;
    const sp = spaced ? this.spacing : 0;
    const [x0, y0, x1, y1] = extent(c);
    const [i0, j0, i1, j1] = g.range(x0 - sp, y0 - sp, x1 + sp, y1 + sp);
    for (let j = j0; j <= j1; j++)
      for (let ii = i0; ii <= i1; ii++)
        for (const k of g.cells[j * g.nx + ii]) {
          if (k === i || this.stamp[k] === s) continue;
          this.stamp[k] = s;
          const other = this.current[k];
          if (other && candidatesConflict(c, other, sp, this.leaderGap)) {
            out.push(k);
            if (out.length >= limit) return out;
          }
        }
    return out;
  }

  /** Pinned, forced and sticky labels stay where they are while chains run. */
  private isMovable(i: number): boolean {
    return !this.fixed(i) && !this.forced.has(i) && !this.sticky.has(i);
  }

  private isFree(i: number, c: Candidate): boolean {
    return this.conflicts(i, c, 1).length === 0;
  }

  place(i: number, c: Candidate): void {
    if (this.journal && !this.journal.has(i)) this.journal.set(i, this.current[i]);
    if (this.current[i]) this.unplace(i);
    this.current[i] = c;
    this.grid.insert(i, ...extent(c));
  }

  unplace(i: number): void {
    if (this.journal && !this.journal.has(i)) this.journal.set(i, this.current[i]);
    const c = this.current[i];
    if (!c) return;
    this.grid.remove(i, ...extent(c));
    this.current[i] = null;
  }

  private previous: (string | null)[] | undefined;

  greedy(previous?: (string | null)[]): void {
    this.previous = previous;
    for (const i of this.order) if (this.fixed(i) && this.feasible[i].length) this.place(i, this.feasible[i][0]);
    // Each area first takes a spot inside itself, by priority: a label set outside its own area
    // must not take the room its neighbour needs inside.
    for (const i of this.order) {
      if (this.fixed(i) || this.labels[i].symbol?.type !== 'polygon') continue;
      const inside = this.resolve(i).filter((c) => c.placement === 'center' && !c.overflow);
      const key = previous?.[i];
      const kept = key ? inside.find((c) => candidateKey(c) === key && this.isFree(i, c)) : undefined;
      if (kept) this.sticky.add(i);
      const chosen = kept ?? inside.find((c) => this.isFree(i, c));
      if (chosen) this.place(i, chosen);
    }
    this.costNeighbours();
    for (const i of this.order) {
      const list = this.feasible[i];
      // A symbol alone has nothing to show, required or not.
      if (this.fixed(i) || this.current[i] || this.isGroup(i) || !(this.labels[i].width > 0 && this.labels[i].height > 0)) continue;
      let chosen: Candidate | null = null;
      const key = previous?.[i];
      if (key) {
        // A leader is kept only while it is needed: a sticky placement stays next to its symbol.
        const sticky = list.find((c) => c.ring === 0 && candidateKey(c) === key);
        if (sticky && this.isFree(i, sticky)) {
          chosen = sticky;
          this.sticky.add(i);
        }
      }
      if (!chosen && list.some((c) => this.isFree(i, c))) chosen = this.resolve(i).find((c) => this.isFree(i, c)) ?? null;
      if (!chosen && this.mode(i) === 'required') {
        this.resolve(i);
        chosen = this.farther[i].find((c) => this.isFree(i, c)) ?? null;
        // Forced only once the chains have had their go.
        if (!chosen) this.pending.add(i);
      }
      if (chosen) this.place(i, chosen);
    }
  }

  /**
   * Required labels still without a spot after the optimizer take their last resort, by mode
   * then priority, and are marked overlapping.
   */
  force(): void {
    for (const i of this.order) {
      if (!this.pending.has(i) || this.current[i]) continue;
      const far = this.reach(i).find((c) => this.isFree(i, c));
      if (far) {
        this.place(i, far);
        continue;
      }
      const chosen = this.leastBad(i, [...this.feasible[i], ...this.farther[i]]) ?? this.leastBad(i, this.blocked[i]);
      if (!chosen) continue;
      this.forced.add(i);
      this.place(i, chosen);
    }
    this.pending.clear();
  }

  /**
   * Clean candidates of a required label on leader rings beyond its farther one, out to
   * `REACH` label heights more, out of the other polygons: a long leader to the sea beats an
   * overlap.
   */
  private reach(i: number): Candidate[] {
    const { settings, unit } = this;
    if (!settings.rings.length || this.labels[i].leader === false) return [];
    const last = Math.max(...settings.rings) + unit;
    const rings = REACH.map((k) => last + k * unit);
    // So far from its area, a name in another one would read as its name.
    const polygon = this.labels[i].symbol?.type === 'polygon';
    const out = buildCandidates(this.labels[i], { ...settings, rings, inside: false }).filter(
      (c) => c.ring > 0 && !this.classify(i, c) && !(polygon && this.inOtherPolygon(i, [c.x0, c.y0, c.x1, c.y1]))
    );
    for (const c of out) c.ring += settings.rings.length + 1;
    return out.sort((a, b) => a.cost - b.cost);
  }

  /** Last resort of a required label: least static hard coverage, then fewest labels overlapped, then lowest cost. */
  private leastBad(i: number, pool: Candidate[]): Candidate | null {
    let best: Candidate | null = null;
    let bestOverlaps = 0;
    for (const c of pool) {
      const overlaps = this.conflicts(i, c).length;
      if (!best || (c.hard - best.hard || overlaps - bestOverlaps || c.cost - best.cost) < 0) {
        best = c;
        bestOverlaps = overlaps;
      }
    }
    return best;
  }

  /**
   * Ejection chains: a hidden label takes a candidate if the at most two labels in its way
   * can move to a free spot (or, through one more ejection, to a spot freed for them). A
   * blocker that cannot move is hidden only when it is optional and of lower priority, so
   * the hierarchy never degrades; a required label left without a spot outranks any optional
   * one, and tries its farther ring too. A label inside its own area is never ejected.
   */
  chain(maxWork: number, deadline: number): void {
    const stop = () => this.work >= maxWork || performance.now() > deadline;
    let improved = true;
    while (improved && !stop()) {
      improved = false;
      for (const i of this.order) {
        if (stop()) return;
        if (this.current[i] || this.fixed(i) || this.isGroup(i)) continue;
        const required = this.pending.has(i);
        if (!required && this.mode(i) !== 'optional') continue;
        for (const c of required ? [...this.resolve(i), ...this.farther[i]] : this.resolve(i)) {
          if (stop()) return;
          const blockers = this.conflicts(i, c, CHAIN_MAX_EJECT + 1);
          if (blockers.length > CHAIN_MAX_EJECT) continue;
          // A label inside its own area keeps it: no other label may take that room from it.
          if (blockers.some((b) => !this.isMovable(b) || this.inOwnArea(b))) continue;
          this.journal = new Map();
          for (const b of blockers) this.unplace(b);
          this.place(i, c);
          let ok = true;
          for (const b of blockers) {
            if (this.relocate(b, CHAIN_DEPTH, stop)) continue;
            if (this.mode(b) === 'required' || (!required && this.priority(b) >= this.priority(i))) {
              ok = false;
              break;
            }
          }
          const journal = this.journal;
          this.journal = null;
          if (ok) {
            this.pending.delete(i);
            improved = true;
            break;
          }
          for (const [t, tc] of journal) {
            this.unplace(t);
            if (tc) this.place(t, tc);
          }
        }
      }
    }
  }

  private relocate(j: number, depth: number, stop: () => boolean): boolean {
    const previous = this.current[j];
    for (const c of this.resolve(j)) {
      if (c !== previous && this.isFree(j, c)) {
        this.place(j, c);
        return true;
      }
    }
    if (depth <= 0 || stop()) return false;
    for (const c of this.feasible[j]) {
      if (c === previous) continue;
      const blockers = this.conflicts(j, c, 2);
      if (blockers.length !== 1) continue;
      const k = blockers[0];
      if (!this.isMovable(k)) continue;
      const kc = this.current[k]!;
      this.unplace(k);
      this.place(j, c);
      if (this.relocate(k, depth - 1, stop)) return true;
      this.unplace(j);
      if (previous) this.place(j, previous);
      this.place(k, kc);
    }
    return false;
  }

  /**
   * Stack the labels of each dense cluster in columns beside it, in the order of their anchors,
   * so that their leaders do not cross: the whole cluster on the right, else on the left, else
   * split at its median between both sides, else only the labels that already needed a leader.
   * Hidden labels of the cluster join when they fit; a label that fits nowhere keeps its place.
   */
  align(): void {
    const s = this.settings;
    if (!s.rings.length) return;
    const near = (a: number, b: number) => Math.hypot(this.labels[a].x - this.labels[b].x, this.labels[a].y - this.labels[b].y) <= ALIGN_REACH * this.unit;
    // The labels shown, and as many hidden ones again, the highest-ranked: a column could show
    // them, while the long tail of a dense map would only cost time.
    const shown = this.order.filter((i) => this.current[i]).length;
    this.alignStop = this.work + ALIGN_WORK * shown;
    let hidden = 0;
    const named = this.order.filter(
      (i) => !this.isGroup(i) && this.absorbed[i] < 0 && this.labels[i].width > 0 && this.labels[i].height > 0 && (!!this.current[i] || hidden++ < shown)
    );
    // A cluster too large for one column is split again with a shorter reach, and when its
    // anchors are all that close, cut in two at the median of its longer side.
    const halve = (group: number[]): number[][] => {
      if (group.length <= ALIGN_MAX) return [group];
      const spread = (axis: 'x' | 'y') => Math.max(...group.map((i) => this.labels[i][axis])) - Math.min(...group.map((i) => this.labels[i][axis]));
      const axis = spread('x') >= spread('y') ? 'x' : 'y';
      const sorted = group.slice().sort((a, b) => this.labels[a][axis] - this.labels[b][axis]);
      const mid = sorted.length >> 1;
      const byRank = (g: number[]) => g.sort((a, b) => this.rank[a] - this.rank[b]);
      return [...halve(byRank(sorted.slice(0, mid))), ...halve(byRank(sorted.slice(mid)))];
    };
    const split = (group: number[], reach: number): number[][] =>
      group.length <= ALIGN_MAX
        ? [group]
        : reach < this.unit
          ? halve(group)
          : this.clusters(group, (a, b) => Math.hypot(this.labels[a].x - this.labels[b].x, this.labels[a].y - this.labels[b].y) <= reach).flatMap((g) => split(g, reach * 0.7));
    for (const cluster of this.clusters(named, near).flatMap((g) => split(g, ALIGN_REACH * this.unit * 0.7))) {
      if (cluster.length < ALIGN_MIN) continue;
      // Callouts, pinned, forced, sticky and inside labels stay; so do labels without leaders.
      const members = cluster.filter((i) => {
        const c = this.current[i];
        return this.labels[i].leader !== false && (c ? this.isMovable(i) && c.placement !== 'inside' && c.placement !== 'center' : this.mode(i) === 'optional');
      });
      // Nothing to show nor tidy: no column could be worth it.
      if (members.length < 2 || !members.some((i) => !this.current[i] || this.current[i]!.ring > 0)) continue;
      if (this.column(members, 'right') || this.column(members, 'left')) continue;
      const xs = members.map((i) => this.labels[i].x).sort((a, b) => a - b);
      const mid = xs[xs.length >> 1];
      const east = members.filter((i) => this.labels[i].x >= mid);
      const west = members.filter((i) => this.labels[i].x < mid);
      const halves = [east.length > 1 && this.column(east, 'right'), west.length > 1 && this.column(west, 'left')];
      if (halves.some(Boolean)) continue;
      if (this.column(members, 'above') || this.column(members, 'below')) continue;
      for (const side of ['right', 'left'] as const) {
        const led = members.filter((i) => {
          const c = this.current[i];
          return c && c.ring > 0 && ((c.x0 + c.x1) / 2 >= this.labels[i].x) === (side === 'right');
        });
        if (led.length > 1) this.column(led, side);
      }
    }
  }

  /** Groups of labels linked by `near`, each in the order given. */
  private clusters(members: number[], near: (a: number, b: number) => boolean): number[][] {
    const root = members.map((_, k) => k);
    const find = (k: number): number => (root[k] === k ? k : (root[k] = find(root[k])));
    for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) if (near(members[a], members[b])) root[find(a)] = find(b);
    const groups = new Map<number, number[]>();
    members.forEach((i, k) => groups.set(find(k), [...(groups.get(find(k)) ?? []), i]));
    return [...groups.values()];
  }

  /**
   * Set the group in a column beside it, at the distance that keeps the most labels, when that
   * shows hidden labels or tidies two leaders or more; a label that does not fit keeps its
   * place. Returns whether a column was set.
   */
  private column(group: number[], side: Side): boolean {
    const s = this.settings;
    const sign = SIGN[side];
    const rows = isRows(side);
    const edges = group.map((i) => {
      const l = this.labels[i];
      return (rows ? l.y : l.x) + sign * symbolExtent(l.symbol, rows ? 0 : sign, rows ? sign : 0, [l.x, l.y]);
    });
    const start = (sign > 0 ? Math.max(...edges) : Math.min(...edges)) + sign * (s.gap + s.rings[0]);
    // Worth it only to show hidden labels, or to tidy labels that already needed a leader. The
    // names it shows count first, then the labels it holds; each label height farther costs
    // an eighth of a name.
    const worth = (kept: number[]) => kept.some((i) => !this.current[i]) || kept.filter((i) => this.current[i]!.ring > 0).length > 1;
    // Rows try labels starting over their anchors and labels ending over them, the one that
    // keeps the most important member nearest first: it wins a tie.
    const flushes: (1 | -1)[] = rows ? [this.preferredFlush(group), -this.preferredFlush(group) as 1 | -1] : [1];
    let best: { at: number; kept: number[]; score: number; flush: 1 | -1 } | null = null;
    for (const flush of flushes)
      for (const attempt of COLUMN_STEPS) {
        if (this.work > this.alignStop) break;
        const at = start + sign * attempt * this.unit;
        const kept = this.fitColumn(group, side, at, false, flush);
        const score = (kept?.filter((i) => !this.current[i]).length ?? 0) + (kept?.length ?? 0) / 4 - attempt / 8;
        if (kept && worth(kept) && (!best || score > best.score)) best = { at, kept, score, flush };
        // Farther cannot do better than the whole group.
        if (kept && group.every((i) => kept.includes(i))) break;
      }
    return best !== null && this.fitColumn(best.kept, side, best.at, true, best.flush) !== null;
  }

  /**
   * The labels that fit in a column at `at`, from the group: a label of the group whose box is
   * blocked, or whose leader crosses another one of the group, leaves it, the lowest-ranked
   * first; a label in the way of the column outside the group joins it if it may move and its
   * anchor is on the column's side of the group, else the label of the group it hinders leaves.
   * Placed for good with `commit`, else put back.
   */
  private fitColumn(group: number[], side: Side, at: number, commit: boolean, flush: 1 | -1 = 1): number[] | null {
    const s = this.settings;
    const [, by0, , by1] = this.bounds;
    const sign = SIGN[side];
    const axis = isRows(side) ? 'y' : 'x';
    const lowest = (misfits: number[]) => misfits.reduce((a, b) => (this.rank[a] > this.rank[b] ? a : b));
    const left = new Set<number>();
    let members = group.slice();
    // A label in the way joins only from between the group and the column: from the far side
    // its leader would cross the whole cluster, from beyond the column it would come from outside.
    const reachable = (o: number) =>
      sign * (this.labels[o][axis] - (sign > 0 ? Math.min(...members.map((m) => this.labels[m][axis])) : Math.max(...members.map((m) => this.labels[m][axis])))) >= 0 &&
      sign * (at - this.labels[o][axis]) > 0;
    const drop = (i: number) => {
      left.add(i);
      members = members.filter((m) => m !== i);
    };
    while (members.length > 1 && members.length <= COLUMN_MAX) {
      // A label keeps its layout; a hidden one joins in its main one.
      const size = (i: number): [number, number] => {
        const c = this.current[i];
        return c ? [c.x1 - c.x0, c.y1 - c.y0] : [this.labels[i].width, this.labels[i].height];
      };
      const [order, cands] = isRows(side)
        ? ((o: number[]) => [o, this.staircase(o, sign, at, o.map(size))] as [number[], Candidate[]])(this.byStart(members, flush))
        : this.untangle(
            members.slice().sort((a, b) => this.labels[a].y - this.labels[b].y || a - b),
            (o) =>
              this.stack(o, sign, at, s.gap, [by0, by1], 'column', (i, box) =>
                leaderGeometry({ anchor: [this.labels[i].x, this.labels[i].y], symbol: this.labels[i].symbol, box, style: s.leaderStyle, symbolGap: s.symbolGap, minGap: s.minGap, polygonInset: s.unit }),
              o.map(size))
          );
      cands.forEach((c, k) => (c.layout = this.current[order[k]]?.layout ?? 0));
      // Leaders out of a dense cluster cross its symbols: only the boxes must be clear, and the
      // leaders short enough to read.
      const length = (c: Candidate) => (c.leader ?? []).reduce((sum, p, k, l) => (k ? sum + Math.hypot(p[0] - l[k - 1][0], p[1] - l[k - 1][1]) : 0), 0);
      const blocked = order.filter((i, k) => this.classify(i, cands[k], true) || length(cands[k]) > COLUMN_LEADER * this.unit);
      if (blocked.length) {
        drop(lowest(blocked));
        continue;
      }
      this.journal = new Map();
      for (const i of order) this.unplace(i);
      const clashing: number[] = [];
      const inTheWay = new Set<number>();
      order.forEach((i, k) => {
        const others = this.conflicts(i, cands[k]);
        if (!others.length) return this.place(i, cands[k]);
        clashing.push(i);
        for (const o of others) if (!members.includes(o) && !left.has(o) && this.joins(o) && reachable(o)) inTheWay.add(o);
      });
      const journal = this.journal;
      this.journal = null;
      if (!clashing.length && commit) return members;
      for (const [t, tc] of journal) {
        this.unplace(t);
        if (tc) this.place(t, tc);
      }
      if (!clashing.length) return members;
      if (inTheWay.size) members = [...members, ...inTheWay];
      else drop(lowest(clashing));
    }
    return null;
  }

  /**
   * Labels in rows start over their anchors (1), the rightmost nearest the cluster, unless the
   * most important member lies left of the middle: ending over their anchors (-1), the leftmost
   * are the nearest, and that member keeps a short leader.
   */
  private preferredFlush(members: number[]): 1 | -1 {
    const xs = members.map((i) => this.labels[i].x).sort((a, b) => a - b);
    const top = members.reduce((a, b) => (this.rank[a] < this.rank[b] ? a : b));
    return this.labels[top].x < xs[xs.length >> 1] ? -1 : 1;
  }

  /** Members in the order rows need: from left to right when labels start over their anchors, else from right to left. */
  private byStart(members: number[], flush: 1 | -1): number[] {
    return members.slice().sort((a, b) => flush * (this.labels[a].x - this.labels[b].x) || a - b);
  }

  /**
   * Candidates for labels in rows above (`sign` -1) or below (1) their cluster, from `at`: each
   * label starts, or ends, right over its anchor, with a vertical leader into its start, or its
   * end, in the order given by `byStart`. A label is set one row farther than any later label
   * whose anchor lies under it, so that no leader runs through a label; labels that do not
   * overlap share a row.
   */
  private staircase(order: number[], sign: 1 | -1, at: number, sizes: [number, number][]): Candidate[] {
    const s = this.settings;
    const n = order.length;
    this.work += n;
    // Labels start over their anchors when the order runs from left to right.
    const start = n < 2 || this.labels[order[0]].x <= this.labels[order[n - 1]].x;
    const x = (k: number) => this.labels[order[k]].x;
    const level = new Array<number>(n).fill(0);
    for (let k = n - 2; k >= 0; k--)
      for (let j = k + 1; j < n; j++) if (Math.abs(x(j) - x(k)) < sizes[k][0] + s.gap) level[k] = Math.max(level[k], level[j] + 1);
    const row = Math.max(...sizes.map(([, h]) => h)) + s.gap;
    return order.map((i, k) => {
      const l = this.labels[i];
      const [w, h] = sizes[k];
      const edge = at + sign * level[k] * row;
      const [x0, x1] = start ? [l.x, l.x + w] : [l.x - w, l.x];
      const box: Box = sign < 0 ? [x0, edge - h, x1, edge] : [x0, edge, x1, edge + h];
      const e = symbolExtent(l.symbol, 0, sign, [l.x, l.y]);
      const lead: Point[] = [[l.x, l.y + sign * (e > 0 ? e + s.symbolGap : 0)], [l.x, edge]];
      return makeCandidate(box, s.leaderBaseCost + (s.leaderLengthCost * polylineLength(lead)) / this.unit, 'column', 1, start ? 'start' : 'end', 'middle', lead);
    });
  }

  /** Whether a placed label may be taken into a column: one that could move there itself. */
  private joins(i: number): boolean {
    const c = this.current[i];
    return !!c && !this.isGroup(i) && this.isMovable(i) && this.labels[i].leader !== false && !['inside', 'center', 'column', 'margin', 'dodge'].includes(c.placement);
  }

  /**
   * Set the groups' blocks, by priority: the members' labels are taken off, and the block takes
   * the candidate that pushes aside the fewest labels, then the cheapest; only movable labels of
   * lower priority may be pushed aside, and they move to a free spot if they have one. In `auto`
   * mode only a group with a member left hidden is tried. When the block finds no room, the
   * members are put back. The hidden labels then take the room the members left, by priority.
   */
  group(): void {
    const blocks = this.order.filter((i) => this.isGroup(i));
    if (!blocks.length) return;
    for (const p of blocks) {
      const g = p - this.count;
      const members = this.groupMembers[g];
      if (!members.length) continue;
      if ((this.groupInputs[g].mode ?? 'auto') === 'auto' && members.every((m) => this.current[m])) continue;
      this.journal = new Map();
      for (const m of members) this.unplace(m);
      let best: { c: Candidate; blockers: number[] } | null = null;
      for (const c of this.feasible[p]) {
        const blockers = this.conflicts(p, c, (best?.blockers.length ?? GROUP_MAX_EJECT) + 1);
        if (blockers.length > (best ? best.blockers.length - 1 : GROUP_MAX_EJECT)) continue;
        // A required label pushed aside might find no room again: a block never pushes one.
        if (
          blockers.some(
            (b) => !this.isMovable(b) || this.mode(b) === 'required' || this.priority(b) >= this.priority(p) || this.inOwnArea(b)
          )
        )
          continue;
        best = { c, blockers };
        if (!blockers.length) break;
      }
      if (best) {
        for (const b of best.blockers) this.unplace(b);
        this.place(p, best.c);
        for (const b of best.blockers) {
          const free = this.resolve(b).find((c) => this.isFree(b, c));
          if (free) this.place(b, free);
        }
      }
      const journal = this.journal;
      this.journal = null;
      if (best) {
        for (const m of members) this.absorbed[m] = g;
        continue;
      }
      for (const [t, tc] of journal) {
        this.unplace(t);
        if (tc) this.place(t, tc);
      }
    }
    this.fill();
  }

  /** Hidden labels take the free spots that moves left behind, by mode then priority. */
  fill(): void {
    for (const i of this.order) {
      if (this.current[i] || this.isGroup(i) || this.absorbed[i] >= 0 || this.fixed(i) || !(this.labels[i].width > 0 && this.labels[i].height > 0)) continue;
      // Ambiguity is costed only once a free spot is in sight, as in the greedy pass.
      if (!this.feasible[i].some((c) => this.isFree(i, c))) continue;
      const c = this.resolve(i).find((c) => this.isFree(i, c));
      if (c) this.place(i, c);
    }
  }

  /** Move each placed label to its best-ranked free candidate, then let hidden ones take the spots freed. */
  polish(): void {
    for (const i of this.order) {
      const cur = this.current[i];
      if (!cur || this.fixed(i) || this.forced.has(i)) continue;
      if (this.sticky.has(i) && candidateKey(cur) === this.previous?.[i]) continue;
      // A required label on the farther ring takes any free candidate closer in.
      const bound = this.farther[i].includes(cur) ? Infinity : cur.cost;
      for (const c of this.resolve(i)) {
        if (c.cost >= bound) break;
        if (this.isFree(i, c)) {
          this.place(i, c);
          break;
        }
      }
    }
    this.fill();
  }

  result(timings: PlacementResult['stats']['timings']): PlacementResult {
    // Finding who stands in a hidden label's way is not the optimizer's work.
    const work = this.work;
    const groups: PlacedGroup[] = this.groupInputs.map((g, k) => {
      const p = this.count + k;
      const l = this.labels[p];
      const c = this.current[p];
      const at = c ? this.textPoint(c) : [l.x, l.y];
      return {
        index: k,
        id: g.id,
        visible: !!c,
        members: c ? this.groupMembers[k] : [],
        placement: c?.placement ?? null,
        ring: c?.ring ?? 0,
        layout: c?.layout ?? 0,
        x: at[0],
        y: at[1],
        textAnchor: c?.textAnchor ?? 'middle',
        baseline: c?.baseline ?? 'middle',
        box: c ? [c.x0, c.y0, c.x1, c.y1] : null,
        leader: c?.leader ?? null
      };
    });
    const labels: PlacedLabel[] = this.labels.slice(0, this.count).map((l, i) => {
      const c = this.current[i];
      if (!c)
        return {
          index: i,
          id: l.id,
          visible: false,
          placement: null,
          ring: 0,
          layout: 0,
          x: l.x,
          y: l.y,
          textAnchor: 'middle',
          baseline: 'middle',
          offset: [0, 0],
          box: null,
          leader: null,
          overlapping: false,
          ...this.hidden(i),
          group: this.absorbed[i] >= 0 ? this.absorbed[i] : null
        };
      const [x, y] = this.textPoint(c);
      return {
        index: i,
        id: l.id,
        visible: true,
        placement: c.placement,
        ring: c.ring,
        layout: c.layout,
        x,
        y,
        textAnchor: c.textAnchor,
        baseline: c.baseline,
        offset: [x - l.x, y - l.y],
        box: [c.x0, c.y0, c.x1, c.y1],
        leader: c.leader,
        overlapping: this.forced.has(i) || (this.fixed(i) && this.conflicts(i, c, 1, false).length > 0) || this.outOfBounds(c),
        blocked: false,
        reason: null,
        by: [],
        byGroups: [],
        group: null
      };
    });
    const placed = labels.filter((l) => l.visible).length;
    return {
      labels,
      groups,
      stats: {
        placed,
        hidden: labels.length - placed,
        overlapping: labels.filter((l) => l.overlapping).length,
        blocked: labels.filter((l) => l.blocked).length,
        work,
        timings
      }
    };
  }

  /** Why hidden label i is hidden, and which labels stand in its way. */
  private hidden(i: number): Pick<PlacedLabel, 'blocked' | 'reason' | 'by' | 'byGroups'> {
    const l = this.labels[i];
    const none = { blocked: false, by: [], byGroups: [] };
    if (!(l.width > 0 && l.height > 0)) return { ...none, reason: 'size' };
    if (this.absorbed[i] >= 0) return { ...none, reason: 'group' };
    // A dodged label is hidden only for want of room in its stack.
    if (l.dodge) return { ...none, reason: 'stack' };
    // In order of cost, ambiguity left aside: costing it for every hidden label of a dense map
    // would take longer than placing them.
    const clean = [...this.feasible[i], ...this.farther[i]];
    if (!clean.length && this.ambiguousOnly[i]) return { ...none, reason: 'ambiguous' };
    if (!clean.length) {
      const [x0, y0, x1, y1] = this.bounds;
      const out = this.blocked[i].length > 0 && this.blocked[i].every((c) => c.bx0 < x0 || c.by0 < y0 || c.bx1 > x1 || c.by1 > y1);
      return { ...none, blocked: true, reason: out ? 'bounds' : 'obstacles' };
    }
    // The spot with the fewest labels in the way, the cheapest first: one is the least there can be.
    let by: number[] = [];
    let fewest = Infinity;
    for (const c of clean) {
      // Stopped at as many as the best so far: no better.
      const others: number[] = this.conflicts(i, c, fewest);
      if (others.length >= fewest) continue;
      fewest = others.length;
      by = others;
      if (fewest <= 1) break;
    }
    by.sort((a, b) => a - b);
    return { ...none, reason: 'labels', by: by.filter((k) => k < this.count), byGroups: by.filter((k) => k >= this.count).map((k) => k - this.count) };
  }

  private textPoint(c: Candidate): Point {
    return [c.textAnchor === 'start' ? c.x0 : c.textAnchor === 'end' ? c.x1 : (c.x0 + c.x1) / 2, c.baseline === 'top' ? c.y0 : c.baseline === 'bottom' ? c.y1 : (c.y0 + c.y1) / 2];
  }

  private outOfBounds(c: Candidate): boolean {
    const [x0, y0, x1, y1] = this.bounds;
    return c.x0 < x0 || c.y0 < y0 || c.x1 > x1 || c.y1 > y1;
  }
}

export function candidateKey(c: { placement: string | null; ring: number; layout?: number }): string | null {
  return c.placement ? `${c.placement}:${c.ring}:${c.layout ?? 0}` : null;
}

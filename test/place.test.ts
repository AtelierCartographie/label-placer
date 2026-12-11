import { describe, expect, it } from 'vitest';
import { DEFAULT_POSITIONS, placeLabels } from '../src/index.ts';
import { segmentHitsBox, segmentsCross } from '../src/geometry.ts';
import { pointInRings } from '../src/polygon.ts';
import type { Box, LabelInput, PlacedLabel, PlaceOptions, Point } from '../src/index.ts';

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOUNDS: Box = [0, 0, 600, 400];

/** Clustered proportional symbols, like towns around a few cities. */
function scene(n: number, seed = 1): LabelInput[] {
  const rnd = mulberry32(seed);
  const centers = Array.from({ length: 6 }, () => [60 + rnd() * 480, 40 + rnd() * 320]);
  return Array.from({ length: n }, (_, i) => {
    const [cx, cy] = centers[i % centers.length];
    const value = Math.pow(rnd(), 3) * 1000;
    return {
      id: i,
      x: cx + (rnd() - 0.5) * 220,
      y: cy + (rnd() - 0.5) * 160,
      width: 20 + rnd() * 50,
      height: 11,
      symbol: { type: 'circle', radius: 1 + 14 * Math.sqrt(value / 1000) },
      priority: value
    };
  });
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const visible = (labels: PlacedLabel[]) => labels.filter((l) => l.visible);

describe('placeLabels', () => {
  const labels = scene(400);
  const legend: Box = [0, 300, 140, 400];
  const options: PlaceOptions = { bounds: BOUNDS, obstacles: [{ type: 'rect', box: legend }] };
  const result = placeLabels(labels, options);

  it('places some labels and hides others in a crowded scene', () => {
    expect(result.stats.placed).toBeGreaterThan(50);
    expect(result.stats.hidden).toBeGreaterThan(0);
  });

  it('never overlaps two optional labels', () => {
    const shown = visible(result.labels);
    for (let a = 0; a < shown.length; a++)
      for (let b = a + 1; b < shown.length; b++) expect(overlaps(shown[a].box!, shown[b].box!)).toBe(false);
  });

  it('keeps labels inside the bounds and off hard obstacles', () => {
    for (const l of visible(result.labels)) {
      const [x0, y0, x1, y1] = l.box!;
      expect(x0 >= 0 && y0 >= 0 && x1 <= 600 && y1 <= 400).toBe(true);
      expect(overlaps(l.box!, legend)).toBe(false);
    }
  });

  it('puts the text point on the box edge given by its alignment', () => {
    for (const l of visible(result.labels)) {
      const [x0, y0, x1, y1] = l.box!;
      expect(l.x).toBeCloseTo(l.textAnchor === 'start' ? x0 : l.textAnchor === 'end' ? x1 : (x0 + x1) / 2);
      expect(l.y).toBeCloseTo(l.baseline === 'top' ? y0 : l.baseline === 'bottom' ? y1 : (y0 + y1) / 2);
      expect(l.offset[0]).toBeCloseTo(l.x - labels[l.index].x);
    }
  });

  it('gives leader candidates a leader and adjacent ones none', () => {
    for (const l of visible(result.labels)) expect(l.ring > 0).toBe(l.leader !== null);
  });

  it('is deterministic under a work budget', () => {
    const again = placeLabels(labels, options);
    expect(again.labels.map((l) => [l.placement, l.ring])).toEqual(result.labels.map((l) => [l.placement, l.ring]));
  });

  it('lets the higher priority win a contested spot', () => {
    const pair: LabelInput[] = [
      { id: 'low', x: 100, y: 100, width: 60, height: 12, priority: 1 },
      { id: 'high', x: 100, y: 100, width: 60, height: 12, priority: 2 }
    ];
    const r = placeLabels(pair, { bounds: [0, 0, 200, 200], positions: ['right'], leader: false, inside: false });
    expect(r.labels.find((l) => l.id === 'high')!.visible).toBe(true);
    expect(r.labels.find((l) => l.id === 'low')!.visible).toBe(false);
  });

  it('never hides a required label', () => {
    const required = labels.map((l, i) => (i % 10 === 0 ? { ...l, mode: 'required' as const } : l));
    const r = placeLabels(required, options);
    required.forEach((l, i) => {
      if (l.mode === 'required') expect(r.labels[i].visible).toBe(true);
    });
  });

  it('keeps a pinned label where it was put and routes others around it', () => {
    const pinned: LabelInput = { id: 'pin', x: 300, y: 200, width: 80, height: 12, mode: 'pinned', offset: [120, -60] };
    const r = placeLabels([...labels, pinned], options);
    const p = r.labels.find((l) => l.id === 'pin')!;
    expect(p.box).toEqual([380, 134, 460, 146]);
    expect(p.textAnchor).toBe('start');
    expect(p.leader).not.toBeNull();
    for (const l of visible(r.labels)) if (l.id !== 'pin') expect(overlaps(l.box!, p.box!)).toBe(false);
  });

  it('puts a label inside its symbol when it fits', () => {
    const r = placeLabels([{ x: 100, y: 100, width: 20, height: 10, symbol: { type: 'circle', radius: 20 } }], { bounds: [0, 0, 200, 200] });
    expect(r.labels[0].placement).toBe('inside');
  });

  it('centers an area label that fits its inscribed circle', () => {
    const r = placeLabels([{ x: 100, y: 100, width: 30, height: 10, symbol: { type: 'area', inscribedRadius: 20 } }], { bounds: [0, 0, 200, 200] });
    expect(r.labels[0].placement).toBe('center');
  });

  it('keeps the previous placement while it stays free', () => {
    const one: LabelInput[] = [{ id: 'a', x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 4 } }];
    const opts: PlaceOptions = { bounds: [0, 0, 200, 200], inside: false };
    const first = placeLabels(one, opts);
    expect(first.labels[0].placement).toBe('right');
    const forced = placeLabels(one, { ...opts, positions: ['bottom-left', 'right'] });
    expect(forced.labels[0].placement).toBe('bottom-left');
    const sticky = placeLabels(one, { ...opts, positions: ['bottom-left', 'right'], previous: first });
    expect(sticky.labels[0].placement).toBe('right');
  });

  it('drops a sticky leader once the label fits next to its symbol again', () => {
    const label: LabelInput = { id: 'a', x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 4 } };
    // Takes the spot right of the symbol, but leaves the leader's way clear.
    const blocker: LabelInput = { id: 'pin', x: 110, y: 96.5, width: 8, height: 5, mode: 'pinned' };
    const opts: PlaceOptions = { bounds: [0, 0, 200, 200], inside: false, positions: ['right'] };
    const first = placeLabels([label, blocker], opts);
    expect(first.labels[0].ring).toBeGreaterThan(0);
    const alone = placeLabels([label], { ...opts, previous: first });
    expect(alone.labels[0].ring).toBe(0);
  });

  it('flushes corner labels sideways despite rounding', () => {
    for (const radius of [7, 23, 24, 31.7]) {
      const r = placeLabels(
        [
          { x: 100, y: 100, width: 40, height: 12, symbol: { type: 'circle', radius } },
          { x: 300, y: 100, width: 40, height: 12, symbol: { type: 'circle', radius } }
        ],
        { bounds: [0, 0, 400, 200], inside: false, positions: ['top-right'] }
      );
      const left = placeLabels(r.labels.map((_, i) => ({ x: 100 + i * 200, y: 100, width: 40, height: 12, symbol: { type: 'circle' as const, radius } })), {
        bounds: [0, 0, 400, 200],
        inside: false,
        positions: ['bottom-left']
      });
      expect(r.labels.map((l) => l.textAnchor)).toEqual(['start', 'start']);
      expect(left.labels.map((l) => l.textAnchor)).toEqual(['end', 'end']);
    }
  });

  it('keeps leaders inside the bounds', () => {
    for (const l of visible(result.labels))
      for (const [x, y] of l.leader ?? []) expect(x >= 0 && y >= 0 && x <= 600 && y <= 400).toBe(true);
  });

  it('gives a required label that cannot avoid a hard obstacle the spot that covers the least of it', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, mode: 'required' };
    // The cheaper spot on the right lies on a large obstacle; the one on the left only grazes one.
    const obstacles: PlaceOptions['obstacles'] = [
      { type: 'rect', box: [100, 90, 150, 110] },
      { type: 'rect', box: [58, 95, 60, 97] }
    ];
    const r = placeLabels([label], { bounds: [0, 0, 200, 200], obstacles, positions: ['right', 'left'], leader: false });
    expect(r.labels[0].placement).toBe('left');
    expect(r.labels[0].overlapping).toBe(true);
  });

  it('counts a leader across a hard symbol against a required label before its overlaps with labels', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 }, mode: 'required' };
    const pins: LabelInput[] = [
      // Right next to the symbol, clear of the leaders.
      { x: 106.5, y: 104, width: 3, height: 2, mode: 'pinned' },
      // Under every box on the left.
      { x: 65, y: 100, width: 10, height: 10, mode: 'pinned' }
    ];
    const r = placeLabels([label, ...pins], {
      bounds: [0, 0, 200, 200],
      // A symbol on the way of every leader to the right, a corner of an obstacle under every box on the left.
      obstacles: [
        { type: 'circle', x: 110, y: 100, radius: 3.5 },
        { type: 'rect', box: [55, 95, 57, 97] }
      ],
      inside: false,
      positions: ['right', 'left'],
      leader: { rings: [10] }
    });
    expect(r.labels[0].placement).toBe('left');
    expect(r.labels[0].overlapping).toBe(true);
  });

  it('lets ejection chains find a spot for a required label before forcing it', () => {
    // A takes the right of its symbol first; B, just below, can only go right, over A's box,
    // since a wall blocks its left but not A's.
    const symbol = { type: 'circle' as const, radius: 3 };
    const a: LabelInput = { x: 200, y: 200, width: 40, height: 10, symbol, priority: 2, mode: 'required', leader: false };
    const b: LabelInput = { x: 200, y: 206, width: 40, height: 10, symbol, priority: 1, mode: 'required', leader: false };
    const options: PlaceOptions = { bounds: BOUNDS, positions: ['right', 'left'], ambiguity: { cost: 0 }, obstacles: [{ type: 'rect', box: [140, 206, 196, 216] }] };
    const r = placeLabels([a, b], options);
    expect(r.stats.overlapping).toBe(0);
    expect(r.labels.map((l) => l.placement)).toEqual(['left', 'right']);
    // The greedy pass alone has to force it.
    expect(placeLabels([a, b], { ...options, optimize: 'none' }).stats.overlapping).toBe(1);
  });

  it('tries one farther leader ring for required labels only', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    const options: PlaceOptions = {
      bounds: [0, 0, 200, 200],
      // Block the boxes next to the symbol and on the first two rings, not the leaders.
      obstacles: [
        { type: 'rect', box: [110, 95, 120, 97] },
        { type: 'rect', box: [125, 103, 130, 105] }
      ],
      inside: false,
      positions: ['right']
    };
    const required = placeLabels([{ ...label, mode: 'required' }], options).labels[0];
    expect(required.ring).toBe(3);
    expect(required.overlapping).toBe(false);
    expect(placeLabels([label], options).labels[0].visible).toBe(false);
  });

  it('sends a required label farther out with a long leader before letting it overlap', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 }, mode: 'required' };
    // Two lines block every box from next to the symbol to the farther ring, not the leaders.
    const r = placeLabels([label], {
      bounds: [0, 0, 300, 200],
      inside: false,
      positions: ['right'],
      obstacles: [{ type: 'line', points: [[108, 0], [108, 200]] }, { type: 'line', points: [[150, 0], [150, 200]] }]
    }).labels[0];
    expect(r.overlapping).toBe(false);
    expect(r.ring).toBe(4);
    expect(r.box[0]).toBeGreaterThan(150);
    expect(r.leader).not.toBeNull();
  });

  it('prefers the sides, right, above, left, below, then the corners', () => {
    expect(DEFAULT_POSITIONS).toEqual(['right', 'top', 'left', 'bottom', 'top-right', 'top-left', 'bottom-right', 'bottom-left']);
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    const r = placeLabels([label], { bounds: [0, 0, 200, 200], inside: false });
    expect(r.labels[0].placement).toBe('right');
    const blocked = placeLabels([label], { bounds: [0, 0, 200, 200], inside: false, obstacles: [{ type: 'rect', box: [104, 96, 150, 110] }] });
    expect(blocked.labels[0].placement).toBe('top');
  });

  it('moves a label away from a symbol as close to it as its own', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    // A symbol without a label, as close to the box on the right as the label's own symbol.
    const other: LabelInput = { x: 150, y: 100, width: 0, height: 0, symbol: { type: 'circle', radius: 3 } };
    const options: PlaceOptions = { bounds: [0, 0, 200, 200], inside: false };
    expect(placeLabels([label, other], options).labels[0].placement).toBe('top');
    expect(placeLabels([label, other], { ...options, ambiguity: { cost: 0 } }).labels[0].placement).toBe('right');
    expect(placeLabels([label], options).labels[0].placement).toBe('right');
  });

  it('treats a label with no size as a symbol alone', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    const dots: LabelInput[] = [20, 30, 40].map((x) => ({ x, y: 180, width: 0, height: 0, symbol: { type: 'circle', radius: 1 } }));
    const r = placeLabels([label, ...dots], { bounds: [0, 0, 200, 200], inside: false });
    // The gap still defaults to a fifth of the label height.
    expect(r.labels[0].box).toEqual([105, 95, 145, 105]);
    expect(r.labels.slice(1).every((l) => !l.visible)).toBe(true);
  });

  it('keeps leaders off small symbols when it can', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    // Too small to block: a soft symbol on the way of the leader to the right.
    const dot: LabelInput = { x: 110, y: 100, width: 0, height: 0, symbol: { type: 'circle', radius: 2 } };
    const r = placeLabels([label, dot], {
      bounds: [0, 0, 200, 200],
      inside: false,
      positions: ['right', 'left'],
      leader: { rings: [10] },
      // Block the spots next to the symbol, not the leaders.
      obstacles: [
        { type: 'rect', box: [105, 95, 114, 98] },
        { type: 'rect', box: [86, 95, 95, 98] }
      ]
    });
    expect(r.labels[0].placement).toBe('left');
    expect(r.labels[0].ring).toBe(1);
  });

  it('runs no leader between a symbol and the name set next to it', () => {
    // Cheyenne above Denver: its name below, on a leader, would pass between Denver's dot and its name.
    const cheyenne: LabelInput = { x: 101.5, y: 100, width: 30, height: 12, symbol: { type: 'circle', radius: 3 } };
    const denver: LabelInput = { x: 95, y: 112, width: 30, height: 12, symbol: { type: 'circle', radius: 3 }, priority: 1 };
    const r = placeLabels([cheyenne, denver], {
      bounds: [0, 0, 300, 300],
      inside: false,
      positions: ['right', 'bottom'],
      leader: { rings: [24], style: 'straight' },
      // A wide gap, for a leader that passes through it without grazing the dot.
      gap: 6,
      ambiguity: { cost: 0 },
      // No room right of Cheyenne.
      obstacles: [{ type: 'rect', box: [104, 88, 160, 103] }]
    });
    // No leader through the gap between a name set next to its dot and the dot.
    expect(r.labels[1].visible).toBe(true);
    for (const [k, l] of r.labels.entries()) {
      if (l.leader || !l.visible) continue;
      const { x, y } = [cheyenne, denver][k];
      const [x0, y0, x1, y1] = l.box!;
      const tie: Box = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      for (const o of r.labels) if (o.leader) expect(o.leader.some((p, n) => n > 0 && segmentHitsBox(...o.leader![n - 1], ...p, ...tie))).toBe(false);
    }
  });

  it('keeps leaders off other symbols by the clear space they keep from their own', () => {
    const label: LabelInput = { x: 100, y: 100, width: 30, height: 12, symbol: { type: 'circle', radius: 3 } };
    // A dot 1.5 off the leader's way: no crossing, but the leader would seem to point at it.
    const dot: LabelInput = { x: 120, y: 104.5, width: 0, height: 0, symbol: { type: 'circle', radius: 3 } };
    const options: PlaceOptions = {
      bounds: [0, 0, 300, 300],
      inside: false,
      positions: ['right'],
      leader: { rings: [30], style: 'straight' },
      obstacles: [{ type: 'rect', box: [110, 90, 130, 96] }]
    };
    expect(placeLabels([label], options).labels[0]).toMatchObject({ visible: true, ring: 1 });
    expect(placeLabels([label, dot], options).labels[0]).toMatchObject({ visible: false, blocked: true });
  });

  it('hides a name nearer another symbol than its own, with ambiguity.hide', () => {
    const label: LabelInput = { x: 100, y: 100, width: 10, height: 12, symbol: { type: 'circle', radius: 3 } };
    // Just off the label's corner: closer to it than its own dot.
    const other: LabelInput = { x: 118, y: 108, width: 0, height: 0, symbol: { type: 'circle', radius: 3 } };
    const options: PlaceOptions = { bounds: [0, 0, 300, 300], inside: false, positions: ['right'], leader: false };
    expect(placeLabels([label, other], options).labels[0]).toMatchObject({ visible: true, placement: 'right' });
    expect(placeLabels([label, other], { ...options, ambiguity: { hide: true } }).labels[0]).toMatchObject({ visible: false, reason: 'ambiguous' });
    // On the same anchor, a second symbol names nothing else.
    expect(placeLabels([label, { ...other, x: 100, y: 100 }], { ...options, ambiguity: { hide: true } }).labels[0]).toMatchObject({ visible: true });
    // Required labels are shown all the same.
    expect(placeLabels([{ ...label, mode: 'required' }, other], { ...options, ambiguity: { hide: true } }).labels[0].visible).toBe(true);
  });

  it('sets a label on two lines when one line does not fit', () => {
    const label: LabelInput = { x: 100, y: 100, width: 100, height: 10, layouts: [{ width: 60, height: 20 }], symbol: { type: 'circle', radius: 3 } };
    const options: PlaceOptions = { bounds: [0, 0, 300, 200], positions: ['right'], leader: false, obstacles: [{ type: 'rect', box: [170, 95, 180, 105] }] };
    const r = placeLabels([label], options).labels[0];
    expect(r.layout).toBe(1);
    expect(r.box).toEqual([105, 90, 165, 110]);
    expect(placeLabels([{ ...label, layouts: undefined }], options).labels[0].visible).toBe(false);
    // Inside a circle only the compact layout fits.
    const inside = placeLabels([{ ...label, symbol: { type: 'circle', radius: 30 }, layouts: [{ width: 40, height: 20 }] }], { bounds: [0, 0, 300, 200] }).labels[0];
    expect([inside.placement, inside.layout]).toEqual(['inside', 1]);
  });

  it('keeps a polygon label wholly inside its polygon, shifted from the anchor if needed', () => {
    // A coastal area: its anchor sits too close to the coast at x = 100 for a centered label.
    const area: LabelInput = { x: 80, y: 50, width: 50, height: 10, symbol: { type: 'polygon', rings: [[[0, 0], [100, 0], [100, 100], [0, 100]]] } };
    const r = placeLabels([area], { bounds: [0, 0, 300, 200] }).labels[0];
    expect(r.placement).toBe('center');
    expect(r.box![0]).toBeGreaterThanOrEqual(0);
    expect(r.box![2]).toBeLessThanOrEqual(100);
  });

  it('puts a polygon label that does not fit wholly outside, and not in another polygon', () => {
    const square = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'polygon' as const, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Point[]] });
    const small: LabelInput = { x: 80, y: 50, width: 50, height: 10, symbol: square(60, 40, 100, 60) };
    const r = placeLabels([small], { bounds: [0, 0, 300, 200], leader: false }).labels[0];
    expect(r.placement).toBe('right');
    expect(r.box![0]).toBeGreaterThanOrEqual(100);
    // With a neighbour on the right, its label goes to the other side.
    const neighbour: LabelInput = { x: 150, y: 20, width: 10, height: 10, symbol: square(100, 0, 200, 100) };
    const both = placeLabels([small, neighbour], { bounds: [0, 0, 300, 200], leader: false }).labels[0];
    expect(both.placement).toBe('left');
    expect(both.box![2]).toBeLessThanOrEqual(60);
  });

  it('sends a polygon label with a leader out of the other polygons when it can', () => {
    const square = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'polygon' as const, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Point[]] });
    // Twice as wide as its area: too much of it would lie over the neighbour.
    const small: LabelInput = { x: 180, y: 50, width: 80, height: 10, symbol: square(160, 40, 200, 60) };
    const neighbour: LabelInput = { x: 250, y: 20, width: 10, height: 10, symbol: square(200, 0, 300, 100) };
    // The spot next to it on the left is taken, on the right it lies in the neighbour.
    const options: PlaceOptions = {
      bounds: [0, 0, 400, 200],
      positions: ['right', 'left'],
      leader: { rings: [10] },
      obstacles: [{ type: 'rect', box: [150, 45, 156, 48] }]
    };
    const r = placeLabels([small, neighbour], options).labels[0];
    expect([r.placement, r.ring]).toEqual(['left', 1]);
    // A little wider than its area, it rather spills over the neighbour, never over the sea.
    const spill = placeLabels([{ ...small, width: 50 }, neighbour], options).labels[0];
    expect([spill.placement, spill.ring]).toEqual(['center', 0]);
    expect(spill.box![0]).toBeGreaterThanOrEqual(160);
  });

  it('lets an area take its own room before a neighbour sets its label there', () => {
    const square = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'polygon' as const, rings: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Point[]] });
    // Too small for its name, and of higher priority: its only way out leads into its neighbour.
    const small: LabelInput = { x: 115, y: 115, width: 60, height: 10, symbol: square(100, 100, 130, 130), priority: 2 };
    const neighbour: LabelInput = { x: 165, y: 115, width: 50, height: 10, symbol: square(130, 105, 200, 125), priority: 1 };
    const r = placeLabels([small, neighbour], { bounds: [0, 0, 300, 200], positions: ['right'], leader: { rings: [10] } });
    expect(r.labels[1].placement).toBe('center');
  });

  it('keeps label boxes off line obstacles, not leaders', () => {
    const label: LabelInput = { x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    const coast = (x: number, soft?: boolean): PlaceOptions['obstacles'] => [{ type: 'line', points: [[x, 0], [x, 200]], soft }];
    const base: PlaceOptions = { bounds: [0, 0, 300, 200], inside: false, positions: ['right', 'left'], leader: false };
    expect(placeLabels([label], { ...base, obstacles: coast(130) }).labels[0].placement).toBe('left');
    expect(placeLabels([label], { ...base, obstacles: coast(130, true) }).labels[0].placement).toBe('left');
    expect(placeLabels([label], base).labels[0].placement).toBe('right');
    // The spot next to the symbol lies across the line; a leader may cross it to the next ring.
    const r = placeLabels([label], { ...base, positions: ['right'], leader: { rings: [10] }, obstacles: coast(108) }).labels[0];
    expect(r.ring).toBe(1);
    expect(r.overlapping).toBe(false);
  });

  it('sends a label to the sea when the land is a soft polygon, and keeps it off a hard one', () => {
    // The sea on the left, land on the right; a town on land, by the shore.
    const land: Point[][] = [[[300, 0], [600, 0], [600, 400], [300, 400]]];
    const town: LabelInput = { x: 304, y: 200, width: 40, height: 10, symbol: { type: 'circle', radius: 3 } };
    const at = (obstacles: PlaceOptions['obstacles']) => placeLabels([town], { bounds: BOUNDS, obstacles }).labels[0];
    expect(at([]).placement).toBe('right');
    // On land, right costs 3; at sea, left costs its rank, 2.
    expect(at([{ type: 'polygon', rings: land, soft: true, cost: 3 }]).placement).toBe('left');
    // A low cost leaves the order of positions as it is.
    expect(at([{ type: 'polygon', rings: land, soft: true, cost: 0.5 }]).placement).toBe('right');
    // A hard polygon is a mask: no box on it (nor any leader across it, like any hard obstacle).
    expect(at([{ type: 'polygon', rings: land }]).box![2]).toBeLessThanOrEqual(300);
  });

  it('stacks the labels of a dense cluster in a column, with leaders that do not cross', () => {
    const rnd = mulberry32(7);
    // Too dense for every name to fit next to its symbol.
    const cluster: LabelInput[] = Array.from({ length: 14 }, (_, i) => ({
      id: i,
      x: 200 + (rnd() - 0.5) * 30,
      y: 150 + (rnd() - 0.5) * 30,
      width: 40 + rnd() * 20,
      height: 11,
      symbol: { type: 'circle', radius: 3 + rnd() * 5 },
      priority: 10 - i
    }));
    const options: PlaceOptions = { bounds: [0, 0, 400, 300], align: 'columns' };
    const r = placeLabels(cluster, options);
    const column = r.labels.filter((l) => l.placement === 'column');
    expect(column.length).toBeGreaterThanOrEqual(3);
    for (const side of ['start', 'end'] as const) {
      const same = column.filter((l) => l.textAnchor === side).sort((a, b) => a.box![1] - b.box![1]);
      // One flush edge, and leaders that never cross.
      expect(new Set(same.map((l) => (side === 'start' ? l.box![0] : l.box![2]).toFixed(6))).size).toBeLessThanOrEqual(1);
      for (let a = 0; a < same.length; a++)
        for (let b = a + 1; b < same.length; b++) {
          const [p, q] = [same[a].leader ?? [], same[b].leader ?? []];
          for (let i = 1; i < p.length; i++) for (let j = 1; j < q.length; j++) expect(segmentsCross(...p[i - 1], ...p[i], ...q[j - 1], ...q[j])).toBe(false);
        }
    }
    const shown = visible(r.labels);
    for (let a = 0; a < shown.length; a++) for (let b = a + 1; b < shown.length; b++) expect(overlaps(shown[a].box!, shown[b].box!)).toBe(false);
    expect(r.stats.placed).toBeGreaterThan(placeLabels(cluster, { ...options, align: 'none' }).stats.placed);
  });

  it('stacks a cluster with no room on its sides in rows above it, with vertical leaders into their start or end', () => {
    // Five towns in a corridor: walls on both sides and below.
    const cluster: LabelInput[] = [270, 278, 286, 292, 300].map((x, i) => ({
      id: i,
      x,
      y: 250 + ((i * 7) % 11),
      width: 38,
      height: 10,
      symbol: { type: 'circle', radius: 3 },
      priority: 10 - i
    }));
    const walls: Box[] = [[0, 0, 262, 400], [345, 0, 600, 400], [0, 275, 600, 400]];
    const r = placeLabels(cluster, { bounds: BOUNDS, align: 'columns', obstacles: walls.map((box) => ({ type: 'rect', box })) });
    const rows = r.labels.filter((l) => l.placement === 'column');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const l of rows) {
      const anchor = cluster[l.index];
      // Above its anchor, starting right over it, the leader vertical into the start.
      expect(l.box![3]).toBeLessThan(anchor.y);
      expect(l.box![0]).toBe(anchor.x);
      expect(l.leader!.every(([x]) => x === anchor.x)).toBe(true);
      expect(l.leader![l.leader!.length - 1]).toEqual([anchor.x, l.box![3]]);
      expect(l.textAnchor).toBe('start');
    }
    // The ones on the left stand higher: no leader runs through a label.
    for (const a of rows)
      for (const b of rows) {
        if (a === b) continue;
        const [x] = a.leader![0];
        const [, yTop] = a.leader![1];
        const [, yBottom] = a.leader![0];
        const through = x > b.box![0] && x < b.box![2] && b.box![3] > yTop && b.box![1] < yBottom;
        expect(through).toBe(false);
      }
    const shown = visible(r.labels);
    for (let a = 0; a < shown.length; a++) for (let b = a + 1; b < shown.length; b++) expect(overlaps(shown[a].box!, shown[b].box!)).toBe(false);
    // With room above on both sides, labels end over their anchors when the most important
    // town is on the left: it stays nearest, with the shortest leader.
    const open: Box[] = [[0, 245, 262, 400], [345, 245, 600, 400], [0, 275, 600, 400]];
    const r2 = placeLabels(cluster, { bounds: BOUNDS, align: 'columns', obstacles: open.map((box) => ({ type: 'rect', box })) });
    const rows2 = r2.labels.filter((l) => l.placement === 'column');
    expect(rows2.length).toBeGreaterThanOrEqual(4);
    for (const l of rows2) {
      expect(l.textAnchor).toBe('end');
      expect(l.box![2]).toBe(cluster[l.index].x);
    }
    const first = rows2.find((l) => l.index === 0)!;
    expect(rows2.every((l) => l.box![3] <= first.box![3])).toBe(true);
  });

  it('sets callouts in a column along the edge, with orthogonal leaders that do not cross', () => {
    const callouts: LabelInput[] = [
      { id: 'a', x: 300, y: 60, width: 60, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'left' },
      { id: 'b', x: 250, y: 150, width: 80, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'left' },
      { id: 'c', x: 320, y: 155, width: 50, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'left' },
      { id: 'd', x: 380, y: 250, width: 70, height: 22, symbol: { type: 'circle', radius: 3 }, callout: true }
    ];
    const r = placeLabels(callouts, { bounds: [0, 0, 500, 300] });
    const left = r.labels.slice(0, 3);
    for (const l of left) {
      expect([l.placement, l.textAnchor, l.box![2]]).toEqual(['margin', 'end', 80]);
      // Horizontal from the label, then vertical to the symbol.
      const [first, ...rest] = l.leader!;
      expect(rest[rest.length - 1]).toEqual([80, (l.box![1] + l.box![3]) / 2]);
      // It starts on the symbol's buffer: radius plus symbolGap (a quarter of h = 22).
      expect(Math.hypot(first[0] - callouts[l.index].x, first[1] - callouts[l.index].y)).toBeCloseTo(3 + 5.5);
    }
    expect(r.labels[3].box![0]).toBe(430);
    for (let a = 0; a < 3; a++)
      for (let b = a + 1; b < 3; b++) {
        expect(overlaps(left[a].box!, left[b].box!)).toBe(false);
        const [p, q] = [left[a].leader!, left[b].leader!];
        for (let i = 1; i < p.length; i++)
          for (let j = 1; j < q.length; j++) expect(segmentsCross(...p[i - 1], ...p[i], ...q[j - 1], ...q[j])).toBe(false);
      }
  });

  it('sets callouts in a row along the top or bottom edge, with leaders vertical from the label', () => {
    const callouts: LabelInput[] = [
      { id: 'a', x: 100, y: 150, width: 70, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'top' },
      { id: 'b', x: 130, y: 200, width: 70, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'top' },
      { id: 'c', x: 400, y: 120, width: 60, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'top' },
      { id: 'd', x: 250, y: 200, width: 60, height: 22, symbol: { type: 'circle', radius: 3 }, callout: 'bottom' }
    ];
    const r = placeLabels(callouts, { bounds: [0, 0, 500, 300] });
    const top = r.labels.slice(0, 3);
    for (const l of top) {
      expect([l.placement, l.textAnchor, l.box![3]]).toEqual(['margin', 'middle', 22]);
      // Vertical from the middle of the label's lower edge, then horizontal to the symbol.
      const end = l.leader![l.leader!.length - 1];
      expect(end).toEqual([(l.box![0] + l.box![2]) / 2, 22]);
      expect(Math.abs(l.leader![0][1] - callouts[l.index].y) < 1e-9 || l.leader!.length === 2).toBe(true);
    }
    // Alone in its span, a label sits right above its anchor, with a single vertical leg.
    expect((top[2].box![0] + top[2].box![2]) / 2).toBe(400);
    expect(top[2].leader).toEqual([[400, 120 - 3 - 5.5], [400, 22]]);
    // Close anchors are pushed apart in their order.
    expect(top[0].box![2]).toBeLessThanOrEqual(top[1].box![0]);
    expect(r.labels[3].box![1]).toBe(278);
    for (let a = 0; a < 3; a++)
      for (let b = a + 1; b < 3; b++) {
        const [p, q] = [top[a].leader!, top[b].leader!];
        for (let i = 1; i < p.length; i++)
          for (let j = 1; j < q.length; j++) expect(segmentsCross(...p[i - 1], ...p[i], ...q[j - 1], ...q[j])).toBe(false);
      }
  });

  it('dodges the names at the ends of lines up or down, with leaders once they no longer face them', () => {
    // Line ends at x = 300: two far apart, three too close for 10 px labels.
    const ends: LabelInput[] = [
      { id: 'a', x: 300, y: 40, width: 50, height: 10, dodge: 'right' },
      { id: 'b', x: 300, y: 150, width: 60, height: 10, dodge: 'right' },
      { id: 'c', x: 300, y: 153, width: 40, height: 10, dodge: 'right' },
      { id: 'd', x: 300, y: 156, width: 40, height: 10, dodge: 'right' },
      { id: 'e', x: 300, y: 250, width: 40, height: 10, dodge: 'right' }
    ];
    const alone = placeLabels([ends[0], ends[4]], { bounds: [0, 0, 400, 300] });
    // Clear of the others: right of its anchor, at its height, flushed left, no leader.
    for (const l of alone.labels) {
      expect(l.placement).toBe('dodge');
      expect(l.textAnchor).toBe('start');
      expect(l.leader).toBeNull();
      expect(l.y).toBe(ends[l.id === 'a' ? 0 : 4].y);
      expect(l.box![0]).toBe(302);
    }
    const r = placeLabels(ends, { bounds: [0, 0, 400, 300] });
    expect(r.stats.placed).toBe(5);
    const [, b, c, d] = r.labels;
    // In the order of their anchors, the middle one at its height, stacked a gap apart.
    expect(c.y).toBeCloseTo(153);
    expect(b.box![3] + 2).toBeCloseTo(c.box![1]);
    expect(c.box![3] + 2).toBeCloseTo(d.box![1]);
    // The stack moved one label height away, for leaders from the line ends to the moved labels.
    expect(c.box![0]).toBe(312);
    expect(c.leader).toBeNull();
    expect(b.leader).toEqual([[302.5, 150], [312, b.y]]);
    // The whole stack stays aligned; a label still facing its line end has no leader.
    expect(r.labels[0].y).toBe(40);
    expect(r.labels[0].box![0]).toBe(312);
    expect(r.labels[0].leader).toBeNull();
    // Labels that share no width make stacks of their own.
    const apart = placeLabels([ends[1], { ...ends[2], x: 100 }], { bounds: [0, 0, 400, 300] });
    expect(apart.labels.map((l) => l.y)).toEqual([150, 153]);

    // Against the top edge, only the labels in the way move down: one far below keeps its height.
    const edge = placeLabels(
      [{ ...ends[0], y: 3 }, { ...ends[1], y: 4 }, ends[4]],
      { bounds: [0, 0, 400, 300] }
    );
    expect(edge.labels.map((l) => l.y)).toEqual([5, 17, 250]);

    // No room for them all: the optional labels of lowest priority go first.
    const tight = placeLabels(
      ends.slice(1, 4).map((l, k) => ({ ...l, y: 15, priority: k })),
      { bounds: [0, 0, 400, 25] }
    );
    expect(tight.labels.map((l) => l.visible)).toEqual([false, true, true]);
    expect(tight.labels[0].blocked).toBe(false);

    // Dodged to the left: flushed right, left of the anchor.
    const left = placeLabels([{ ...ends[0], x: 100, dodge: 'left' }], { bounds: [0, 0, 400, 300] });
    expect(left.labels[0].textAnchor).toBe('end');
    expect(left.labels[0].box![2]).toBe(98);
  });

  it('tells why each hidden label is hidden, and which labels stand in its way', () => {
    const at = (id: string, x: number, y: number, extra: Partial<LabelInput> = {}): LabelInput => ({ id, x, y, width: 40, height: 10, symbol: { type: 'circle', radius: 2 }, leader: false, ...extra });
    const r = placeLabels(
      [
        // Too wide for the page on every side.
        at('wide', 100, 100, { width: 300 }),
        // Walled in by a hard obstacle.
        at('walled', 300, 100),
        // Two on one spot, with one position: the lower one goes, behind the higher one.
        at('high', 100, 200, { priority: 2 }),
        at('low', 100, 200, { priority: 1, width: 60 }),
        // A symbol alone.
        at('symbol', 300, 200, { width: 0, height: 0 })
      ],
      { bounds: [0, 0, 400, 300], positions: ['right'], obstacles: [{ type: 'rect', box: [230, 60, 370, 140] }] }
    );
    const [wide, walled, high, low, symbol] = r.labels;
    expect(wide).toMatchObject({ visible: false, reason: 'bounds', blocked: true, by: [] });
    expect(walled).toMatchObject({ visible: false, reason: 'obstacles', blocked: true, by: [] });
    expect(high).toMatchObject({ visible: true, reason: null, by: [] });
    expect(low).toMatchObject({ visible: false, reason: 'labels', blocked: false, by: [2], byGroups: [] });
    expect(symbol).toMatchObject({ visible: false, reason: 'size', by: [] });
  });

  it('keeps clear space between labels, thinning the dense areas first', () => {
    const spaced = placeLabels(labels, { ...options, spacing: 6 });
    const gap = (a: Box, b: Box) => Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);
    const shown = visible(spaced.labels);
    for (let a = 0; a < shown.length; a++)
      for (let b = a + 1; b < shown.length; b++) expect(gap(shown[a].box!, shown[b].box!)).toBeGreaterThanOrEqual(6 - 1e-9);
    expect(spaced.stats.placed).toBeLessThan(result.stats.placed);
    // The most important labels stay.
    const top = labels.map((_, i) => i).sort((a, b) => labels[b].priority! - labels[a].priority!).slice(0, 10);
    expect(top.filter((i) => spaced.labels[i].visible).length).toBeGreaterThanOrEqual(top.filter((i) => result.labels[i].visible).length - 1);
  });

  it('names a group too dense to name one by one with a block around it, its members hidden', () => {
    // Eight islands too close for their names, and a town far away.
    const islands: LabelInput[] = Array.from({ length: 8 }, (_, i) => ({
      id: 'i' + i,
      x: 300 + (i % 4) * 9,
      y: 200 + Math.floor(i / 4) * 9,
      width: 50,
      height: 10,
      symbol: { type: 'circle', radius: 2 },
      priority: 8 - i,
      leader: false
    }));
    const town: LabelInput = { id: 't', x: 100, y: 100, width: 40, height: 10, symbol: { type: 'circle', radius: 3 }, priority: 1 };
    const all = [...islands, town];
    const group = { id: 'g', members: islands.map((_, i) => i), width: 120, height: 34 };
    const alone = placeLabels(all, { bounds: BOUNDS });
    expect(visible(alone.labels.slice(0, 8)).length).toBeLessThan(8);
    expect(alone.groups).toEqual([]);

    const r = placeLabels(all, { bounds: BOUNDS, groups: [group] });
    const [g] = r.groups;
    expect(g.visible).toBe(true);
    expect(g.members).toEqual(group.members);
    for (const l of r.labels.slice(0, 8)) expect([l.visible, l.group]).toEqual([false, 0]);
    expect([r.labels[8].visible, r.labels[8].group]).toEqual([true, null]);
    // Around the extent of the islands, clear of their symbols.
    const [x0, y0, x1, y1] = g.box!;
    expect(x1 - x0).toBe(120);
    expect(x0 >= 300 + 27 + 2 || x1 <= 298 || y0 >= 200 + 9 + 2 || y1 <= 198).toBe(true);

    // Auto: no block when every member has its own name.
    const roomy = placeLabels(all.map((l, i) => (i < 8 ? { ...l, x: 60 + i * 60 } : l)), { bounds: BOUNDS, groups: [group] });
    expect(roomy.groups[0].visible).toBe(false);
    expect(visible(roomy.labels.slice(0, 8)).length).toBe(8);
    // Always: the block whenever it fits.
    const always = placeLabels(all.map((l, i) => (i < 8 ? { ...l, x: 60 + i * 60 } : l)), { bounds: BOUNDS, groups: [{ ...group, mode: 'always' }] });
    expect(always.groups[0].visible).toBe(true);
    expect(visible(always.labels.slice(0, 8)).length).toBe(0);
  });

  it('puts the members back when the block of their group finds no room', () => {
    const members: LabelInput[] = [0, 1, 2].map((i) => ({ x: 300 + i * 6, y: 200, width: 30, height: 10, symbol: { type: 'circle', radius: 2 }, priority: 3 - i }));
    const r = placeLabels(members, { bounds: BOUNDS, groups: [{ members: [0, 1, 2], width: 900, height: 30 }] });
    expect(r.groups[0].visible).toBe(false);
    expect(r.labels.every((l) => l.group === null)).toBe(true);
    expect(visible(r.labels).length).toBeGreaterThan(0);
  });

  it('places more labels with ejection chains than greedily, without losing higher ones', () => {
    const greedy = placeLabels(labels, { ...options, optimize: 'none' });
    expect(result.stats.placed).toBeGreaterThanOrEqual(greedy.stats.placed);
  });
});

describe('polygon slots', () => {
  it('tries a label in the far arm of an L where it fits, below a leader', async () => {
    const { buildCandidates } = await import('../src/candidates.ts');
    // An L: a narrow vertical arm at the anchor, a wide foot far below.
    const rings = [[[0, 0], [20, 0], [20, 200], [200, 200], [200, 230], [0, 230]] as Point[]];
    const settings = { positions: DEFAULT_POSITIONS, gap: 2, inside: true, rings: [10], leaderStyle: 'straight' as const, symbolGap: 1, minGap: 1, leaderBaseCost: 8, leaderLengthCost: 2, areaOverflowCost: 1, unit: 12 };
    const candidates = buildCandidates({ x: 10, y: 20, width: 120, height: 12, symbol: { type: 'polygon', rings } }, settings);
    const inside = candidates.filter((c) => c.placement === 'center');
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.every((c) => c.y0 >= 200 && c.y1 <= 230 && c.x0 >= 0 && c.x1 <= 200)).toBe(true);
    expect(Math.max(...inside.map((c) => c.cost))).toBeLessThan(Math.min(...candidates.filter((c) => c.leader).map((c) => c.cost)));
  });
});

describe('names over neighbouring polygons', () => {
  it('sets a name with a leader over an unnamed neighbour rather than over a named one', () => {
    const square = (x0: number, y0: number, x1: number, y1: number): Point[][] => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
    const labels: LabelInput[] = [
      // Too small for its name, between a named area on its right and an unnamed one on its left.
      { x: 205, y: 150, width: 60, height: 12, symbol: { type: 'polygon', rings: square(200, 145, 210, 155) }, mode: 'required' },
      { x: 300, y: 150, width: 60, height: 12, symbol: { type: 'polygon', rings: square(210, 0, 400, 300) } },
      { x: 100, y: 150, width: 0, height: 0, symbol: { type: 'polygon', rings: square(0, 0, 200, 300) } }
    ];
    const [l, named] = placeLabels(labels, { bounds: [0, 0, 400, 300] }).labels;
    expect(named.placement).toBe('center');
    expect(l.leader).not.toBeNull();
    expect(l.box![2]).toBeLessThanOrEqual(200);
  });
});

describe('names at sea', () => {
  const square = (x0: number, y0: number, x1: number, y1: number): Point[][] => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
  // Two islands, one above the other; the southern one's anchor close to their border.
  const labels: LabelInput[] = [
    { x: 120, y: 120, width: 30, height: 12, symbol: { type: 'polygon', rings: square(100, 100, 140, 140) } },
    { x: 120, y: 146, width: 70, height: 12, symbol: { type: 'polygon', rings: square(100, 140, 140, 180) }, mode: 'required' }
  ];

  it('points a name next to its area into it with a short leader', () => {
    const [, south] = placeLabels(labels, { bounds: [0, 0, 300, 300] }).labels;
    expect(south.placement).not.toBe('center');
    expect(south.ring).toBe(0);
    expect(south.leader).not.toBeNull();
    // From within the southern island, about one label height deep, to the box.
    const [sx, sy] = south.leader![0];
    expect(pointInRings(sx, sy, square(100, 140, 140, 180))).toBe(true);
    const [x0, y0, x1, y1] = south.box!;
    expect(Math.hypot(Math.max(0, 100 - sx, sx - 140), Math.max(0, 140 - sy, sy - 180))).toBe(0);
    const end = south.leader!.at(-1)!;
    expect(end[0] >= x0 - 1e-9 && end[0] <= x1 + 1e-9 && end[1] >= y0 - 1e-9 && end[1] <= y1 + 1e-9).toBe(true);
    expect(Math.hypot(end[0] - sx, end[1] - sy)).toBeLessThan(2 * 12);
  });

  it('keeps a name at sea off the border of two areas, nearer its own, without leaders', () => {
    const [, south] = placeLabels(labels, { bounds: [0, 0, 300, 300], leader: false }).labels;
    expect(south.leader).toBeNull();
    // Nearer its own outline than the northern island's, by half a label height at least.
    const [x0, y0, x1, y1] = south.box!;
    const toNorth = Math.hypot(Math.max(0, 100 - x1, x0 - 140), Math.max(0, y0 - 140));
    const toSouth = Math.hypot(Math.max(0, 100 - x1, x0 - 140), Math.max(0, 140 - y1, y0 - 180));
    expect(toNorth).toBeGreaterThanOrEqual(toSouth + 6);
  });
});

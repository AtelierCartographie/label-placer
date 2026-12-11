import { describe, expect, it } from 'vitest';
import { placeText } from '../src/plot.ts';
import type { PlacementResult } from '../src/index.ts';

// Just enough of a DOM for the adapter: elements with attributes, children and text.
class FakeElement {
  tagName: string;
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  private text = '';
  // As in the DOM: the text of the children, and setting it replaces them.
  get textContent(): string {
    return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text;
  }
  set textContent(value: string) {
    this.children = [];
    this.text = value;
  }
  constructor(tag: string) {
    this.tagName = tag;
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  append(...nodes: FakeElement[]) {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
}
const document = { createElementNS: (_: string, tag: string) => new FakeElement(tag), createElement: (tag: string) => new FakeElement(tag) };

/** A text mark as Plot hands it to `render`: a typed index and the default rendering from `next`. */
function render(names: string[], x: number[], y: number[], options: Parameters<typeof placeText>[0], r?: number[], projection?: unknown, extra: Record<string, unknown> = {}, scales: Record<string, unknown> = {}) {
  const index = Uint32Array.from(names.keys());
  const next = () => {
    const g = new FakeElement('g');
    for (const i of index) {
      const t = new FakeElement('text');
      t.textContent = names[i];
      g.append(t);
    }
    return g;
  };
  const dimensions = { width: 400, height: 300, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 };
  const context = { document, ownerSVGElement: new FakeElement('svg'), projection };
  const fn = placeText(options) as unknown as (...args: unknown[]) => FakeElement;
  return fn(index, scales, { x, y, text: names, r, ...extra }, dimensions, context, next);
}

describe('placeText', () => {
  it('moves the texts of a Plot text mark to their places and draws the leaders', () => {
    let result: PlacementResult | undefined;
    const out = render(['Alpha', 'Beta'], [100, 300], [100, 200], { onPlace: (r) => (result = r) }, [5, 5]);
    expect(result!.stats.placed).toBe(2);
    const [leaders, texts] = out.children;
    expect(texts.children).toHaveLength(2);
    // Right of its circle by default, flushed left, centred on its box.
    const alpha = texts.children[0];
    expect(alpha.getAttribute('text-anchor')).toBe('start');
    expect(alpha.getAttribute('transform')).toMatch(/^translate\(10\d\.\d*,100\)$/);
    expect(leaders.children).toHaveLength(0);
  });

  it('removes the hidden labels, and marks them in debug mode', () => {
    let result: PlacementResult | undefined;
    // Two labels on the same anchor, with no leader and a single position: one has to go.
    const options = { positions: ['right' as const], leader: false as const, onPlace: (r: PlacementResult) => (result = r) };
    const out = render(['Alpha', 'Beta'], [100, 100], [100, 100], options);
    expect(out.children[1].children).toHaveLength(1);
    expect(result!.labels.filter((l) => !l.visible && !l.blocked)).toHaveLength(1);
    const debug = render(['Alpha', 'Beta'], [100, 100], [100, 100], { ...options, debug: true });
    // A ring at the hidden label's anchor, saying who took its room, and a dashed line to it.
    const [ring, line] = debug.children[2].children;
    expect(debug.children[2].children).toHaveLength(2);
    expect(ring.children[0].textContent).toBe('Beta: hidden by Alpha');
    expect(line.getAttribute('stroke-dasharray')).toBe('2,2');
  });

  it('dodges the names at the ends of lines, right of their anchors', () => {
    let result: PlacementResult | undefined;
    const out = render(['Alpha', 'Beta'], [300, 300], [100, 102], { dodge: 'right', onPlace: (r) => (result = r) });
    expect(result!.labels.map((l) => l.placement)).toEqual(['dodge', 'dodge']);
    const [first, second] = result!.labels;
    expect(first.y).toBeLessThan(second.y);
    expect(first.box![3]).toBeLessThanOrEqual(second.box![1]);
    expect(out.children[0].children).toHaveLength(2);
  });

  it('tells a label blocked by an obstacle from one crowded out', () => {
    let result: PlacementResult | undefined;
    render(['Alpha'], [100], [100], { positions: ['right'], leader: false, obstacles: [{ type: 'rect', box: [90, 80, 200, 120] }], onPlace: (r) => (result = r) });
    expect(result!.labels[0].blocked).toBe(true);
    expect(result!.stats.blocked).toBe(1);
  });

  it('projects the land through the plot projection, so that names prefer the sea', () => {
    // An identity projection: longitude and latitude are already pixels.
    const projection = {
      stream: (sink: { point(x: number, y: number): void }) => sink
    };
    const land = { type: 'Polygon', coordinates: [[[105, 0], [400, 0], [400, 300], [105, 300], [105, 0]]] };
    let result: PlacementResult | undefined;
    render(['Alpha'], [100], [100], { land, positions: ['right', 'left'], onPlace: (r) => (result = r) }, [3], projection);
    expect(result!.labels[0].placement).toBe('left');
    render(['Alpha'], [100], [100], { positions: ['right', 'left'], onPlace: (r) => (result = r) }, [3], projection);
    expect(result!.labels[0].placement).toBe('right');
  });

  it('never sets a name over a dot, however small', () => {
    let result: PlacementResult | undefined;
    // Beta's dot sits right of Alpha, where Alpha's only spot is.
    const options = { positions: ['right' as const], leader: false as const, onPlace: (r: PlacementResult) => (result = r) };
    render(['Alpha', 'Beta'], [100, 115], [100, 100], options, [2, 2]);
    expect(result!.labels[0].visible).toBe(false);
    expect(result!.labels[0].blocked).toBe(true);
    // The engine's own threshold, given back, lets it cover the dot for a small cost.
    render(['Alpha', 'Beta'], [100, 115], [100, 100], { ...options, symbolObstacles: { hardMinRadius: 3 } }, [2, 2]);
    expect(result!.labels[0].visible).toBe(true);
  });

  it('names polygons from a geometry channel, inside their outline, the largest first', () => {
    const projection = { stream: (sink: { point(x: number, y: number): void }) => sink };
    const square = (x0: number, y0: number, s: number) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]] });
    let result: PlacementResult | undefined;
    render(['Big', 'Tiny'], [150, 305], [150, 105], { onPlace: (r) => (result = r) }, undefined, projection, { geometry: [square(100, 100, 100), square(300, 100, 10)] });
    const [big, tiny] = result!.labels;
    expect(big.placement).toBe('center');
    // Too small for its name: outside its square, wholly.
    expect(tiny.visible).toBe(true);
    expect(tiny.box![0] >= 310 || tiny.box![2] <= 300 || tiny.box![1] >= 110 || tiny.box![3] <= 100).toBe(true);
  });

  it('breaks the name of a polygon over two lines when that fits it inside', () => {
    const projection = { stream: (sink: { point(x: number, y: number): void }) => sink };
    const tall = { type: 'Polygon', coordinates: [[[100, 100], [150, 100], [150, 160], [100, 160], [100, 100]]] };
    let result: PlacementResult | undefined;
    const out = render(['North Dakota'], [125], [130], { onPlace: (r) => (result = r) }, undefined, projection, { geometry: [tall] });
    expect(result!.labels[0]).toMatchObject({ placement: 'center', layout: 1 });
    const spans = out.children[1].children[0].children;
    expect(spans.map((t) => t.textContent)).toEqual(['North', 'Dakota']);
    expect(spans[1].getAttribute('dy')).toBe('1em');
    // Not a point's name, unless asked.
    render(['North Dakota'], [125], [130], { onPlace: (r) => (result = r) }, [3]);
    expect(result!.labels[0].layout).toBe(0);
  });

  it('breaks a name of three words or more over three lines when two are still too wide', () => {
    const projection = { stream: (sink: { point(x: number, y: number): void }) => sink };
    // 6 pixels a character without a canvas: "Kensington" is 60 wide, "and Chelsea" 66.
    const narrow = { type: 'Polygon', coordinates: [[[100, 100], [163, 100], [163, 180], [100, 180], [100, 100]]] };
    let result: PlacementResult | undefined;
    const out = render(['Kensington and Chelsea'], [131.5], [140], { onPlace: (r) => (result = r) }, undefined, projection, { geometry: [narrow] });
    expect(result!.labels[0]).toMatchObject({ placement: 'center', layout: 2 });
    expect(out.children[1].children[0].children.map((t) => t.textContent)).toEqual(['Kensington', 'and', 'Chelsea']);
  });

  it('breaks a name after a hyphen, which stays on the first line', () => {
    const projection = { stream: (sink: { point(x: number, y: number): void }) => sink };
    const tall = { type: 'Polygon', coordinates: [[[100, 100], [190, 100], [190, 160], [100, 160], [100, 100]]] };
    const out = render(['Alpes-de-Haute-Provence'], [145], [130], {}, undefined, projection, { geometry: [tall] });
    expect(out.children[1].children[0].children.map((t) => t.textContent)).toEqual(['Alpes-de-', 'Haute-Provence']);
  });

  it('sets the short form of a name where the full one finds no room', () => {
    // Hard everywhere but a 40 × 20 window around the dot: room for "RI", not for "Rhode Island".
    const walls = [
      [0, 0, 400, 140],
      [0, 160, 400, 300],
      [0, 140, 180, 160],
      [220, 140, 400, 160]
    ].map((box) => ({ type: 'rect' as const, box: box as [number, number, number, number] }));
    let result: PlacementResult | undefined;
    const out = render(['Rhode Island'], [200], [150], { obstacles: walls, onPlace: (r) => (result = r) }, [3], undefined, { short: ['RI'] });
    expect(result!.labels[0]).toMatchObject({ visible: true, layout: 1 });
    expect(out.children[1].children[0].textContent).toBe('RI');
    // Without a short form, hidden; with room, the full name, even with a short form.
    render(['Rhode Island'], [200], [150], { obstacles: walls, onPlace: (r) => (result = r) }, [3]);
    expect(result!.labels[0].visible).toBe(false);
    render(['Rhode Island'], [200], [150], { onPlace: (r) => (result = r) }, [3], undefined, { short: ['RI'] });
    expect(result!.labels[0]).toMatchObject({ visible: true, layout: 0, ring: 0 });
  });

  it('prefers the short form to a leader with a low shortCost, as an atlas would', () => {
    // Walls left and right of the dot: room above it for "RI", not for "Rhode Island", which goes up on a leader.
    const walls = [
      [100, 140, 180, 160],
      [220, 140, 300, 160]
    ].map((box) => ({ type: 'rect' as const, box: box as [number, number, number, number] }));
    let result: PlacementResult | undefined;
    render(['Rhode Island'], [200], [150], { obstacles: walls, onPlace: (r) => (result = r) }, [3], undefined, { short: ['RI'] });
    expect(result!.labels[0]).toMatchObject({ visible: true, layout: 0 });
    expect(result!.labels[0].leader).not.toBeNull();
    render(['Rhode Island'], [200], [150], { obstacles: walls, shortCost: 10, onPlace: (r) => (result = r) }, [3], undefined, { short: ['RI'] });
    expect(result!.labels[0]).toMatchObject({ visible: true, layout: 1, leader: null });
  });

  it('keeps the names of a second text mark off those of the first, in the same plot', () => {
    const svg = new FakeElement('svg');
    const dimensions = { width: 400, height: 300, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 };
    const mark = (names: string[], x: number[], y: number[], options: Parameters<typeof placeText>[0]) => {
      const next = () => {
        const g = new FakeElement('g');
        for (const name of names) {
          const t = new FakeElement('text');
          t.textContent = name;
          g.append(t);
        }
        return g;
      };
      const fn = placeText(options) as unknown as (...args: unknown[]) => FakeElement;
      return fn(Uint32Array.from(names.keys()), {}, { x, y }, dimensions, { document, ownerSVGElement: svg }, next);
    };
    let first: PlacementResult | undefined;
    let second: PlacementResult | undefined;
    let labels: unknown[] = [];
    mark(['Alpha'], [100], [100], { onPlace: (r, l) => ((first = r), (labels = l)) });
    expect(labels).toHaveLength(1);
    // Right of the same anchor, where the first mark set its name: the second one goes elsewhere.
    mark(['Beta'], [100], [100], { onPlace: (r) => (second = r) });
    const [a, b] = [first!.labels[0].box!, second!.labels[0].box!];
    expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false);
    // Another plot starts afresh.
    render(['Beta'], [100], [100], { onPlace: (r) => (second = r) });
    expect(second!.labels[0].placement).toBe(first!.labels[0].placement);
  });

  it('measures a text Plot broke over lines by its longest line', () => {
    let result: PlacementResult | undefined;
    const index = Uint32Array.from([0]);
    const next = () => {
      const g = new FakeElement('g');
      const t = new FakeElement('text');
      for (const [k, line] of ['Saint-Pierre', 'et Miquelon'].entries()) {
        const span = new FakeElement('tspan');
        span.textContent = line;
        if (k) span.setAttribute('dy', '1.1em');
        t.append(span);
      }
      g.append(t);
      return g;
    };
    const fn = placeText({ onPlace: (r) => (result = r) }) as unknown as (...args: unknown[]) => FakeElement;
    const dimensions = { width: 400, height: 300, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 };
    const out = fn(index, {}, { x: [100], y: [100] }, dimensions, { document, ownerSVGElement: new FakeElement('svg') }, next);
    const box = result!.labels[0].box!;
    // 12 characters at 10px × 0.6 without a canvas; 1.2 + 1.1 ems high.
    expect(box[2] - box[0]).toBeCloseTo(72);
    expect(box[3] - box[1]).toBeCloseTo(23);
    expect(out.children[1].children[0].children.map((t) => t.textContent)).toEqual(['Saint-Pierre', 'et Miquelon']);
  });

  it('finds each name again by its text for previous, when a filter changes the rows', () => {
    let first: PlacementResult | undefined;
    let second: PlacementResult | undefined;
    // A wall right of Alpha sends it left the first time.
    render(['Alpha', 'Beta'], [100, 300], [100, 200], { obstacles: [{ type: 'rect', box: [104, 90, 160, 110] }], onPlace: (r) => (first = r) }, [3, 3]);
    expect(first!.labels[0].placement).toMatch(/left/);
    expect(first!.labels.map((p) => p.id)).toEqual(['Alpha', 'Beta']);
    // The next year: the wall is gone and the rows come in another order. Alpha stays left.
    render(['Beta', 'Alpha'], [300, 102], [200, 101], { previous: first, onPlace: (r) => (second = r) }, [3, 3]);
    expect(second!.labels[1].placement).toBe(first!.labels[0].placement);
    // An id channel wins over the text; texts that repeat fall back to the index.
    let byId: PlacementResult | undefined;
    render(['Alpha', 'Beta'], [100, 300], [100, 200], { onPlace: (r) => (byId = r) }, [3, 3], undefined, { id: ['a', 'b'] });
    expect(byId!.labels.map((p) => p.id)).toEqual(['a', 'b']);
    let twice: PlacementResult | undefined;
    render(['Paris', 'Paris'], [100, 300], [100, 200], { onPlace: (r) => (twice = r) }, [3, 3]);
    expect(twice!.labels.map((p) => p.id)).toEqual([0, 1]);
  });

  it('hands Plot scales to an obstacles function, and leaves an obstacles array as it was', () => {
    let seen: unknown;
    const x = (v: unknown) => Number(v) * 2;
    render(['Alpha'], [100], [100], { obstacles: (_project, scales) => ((seen = scales.x), []) }, [3], undefined, {}, { x });
    expect(seen).toBe(x);
    const projection = { stream: (sink: { point(x: number, y: number): void }) => sink };
    const land = { type: 'Polygon', coordinates: [[[105, 0], [400, 0], [400, 300], [105, 300], [105, 0]]] };
    const obstacles: { type: 'rect'; box: [number, number, number, number] }[] = [];
    render(['Alpha'], [100], [100], { land, obstacles }, [3], projection);
    expect(obstacles).toHaveLength(0);
  });
});

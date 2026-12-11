import { debugMarks } from './debug.ts';
import { placeLabels } from './index.ts';
import type { LabelInput, LabelMode, Obstacle, PlaceOptions, PlacementResult, Point } from './types.ts';

/**
 * Observable Plot adapter: a `render` function for a text mark, which places its labels and
 * draws their leaders. Plot is not a dependency: this reads what Plot hands a mark's `render`.
 *
 * ```js
 * Plot.text(cities, {
 *   x: 'lon', y: 'lat', text: 'name',
 *   channels: { r: { value: 'population', scale: 'r' } },
 *   render: placeText({ land })
 * })
 * ```
 */

/** The channels this adapter reads, in Plot's screen space (`r` through the `r` scale). */
interface PlotValues {
  x?: ArrayLike<number>;
  y?: ArrayLike<number>;
  text?: ArrayLike<unknown>;
  r?: ArrayLike<number>;
  priority?: ArrayLike<number>;
  mode?: ArrayLike<LabelMode>;
  /**
   * A short form of each text, a postal code or a number (a custom channel, no scale): set
   * where the full one finds no room near its symbol, rather than send it far on a leader,
   * hide it or overlap it.
   */
  short?: ArrayLike<unknown>;
  /** The polygon each label names, as GeoJSON in longitude and latitude (a custom channel, no scale). */
  geometry?: ArrayLike<GeoJSONLike | null | undefined>;
  /**
   * What ties a label to itself from one render to the next, for `previous` (a custom channel,
   * no scale): by default its text, when the texts are unique, else its index in the data.
   */
  id?: ArrayLike<unknown>;
}

/** Plot's scales as `render` receives them: `x` and `y` from data to pixels, when the plot has them. */
export interface PlotScales {
  x?: (value: unknown) => number;
  y?: (value: unknown) => number;
  [name: string]: unknown;
}

interface PlotDimensions {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
}

/** A d3 geo stream, which Plot's projection feeds. */
interface GeoStream {
  point(x: number, y: number): void;
  lineStart(): void;
  lineEnd(): void;
  polygonStart(): void;
  polygonEnd(): void;
  sphere?(): void;
}

interface PlotContext {
  document: Document;
  ownerSVGElement?: SVGSVGElement;
  projection?: { stream(sink: GeoStream): GeoStream } | null;
}

type Render = (
  index: ArrayLike<number>,
  scales: unknown,
  values: PlotValues,
  dimensions: PlotDimensions,
  context: PlotContext,
  next: (index: ArrayLike<number>, scales: unknown, values: PlotValues, dimensions: PlotDimensions, context: PlotContext) => SVGElement | null
) => SVGElement | null;

/** GeoJSON, as far as land goes: polygons, alone or in features and collections. */
type GeoJSONLike =
  | { type: 'FeatureCollection'; features: GeoJSONLike[] }
  | { type: 'Feature'; geometry: GeoJSONLike | null }
  | { type: 'GeometryCollection'; geometries: GeoJSONLike[] }
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] }
  | { type: string };

export interface PlotPlacementOptions extends Omit<PlaceOptions, 'bounds' | 'obstacles'> {
  /**
   * Land, as GeoJSON polygons in longitude and latitude, projected with the plot's projection:
   * a soft polygon costing `landCost` times the share of a box on it (default 2.5, above the
   * spot left of a symbol) and its outline as a soft line, so that names prefer the sea.
   */
  land?: GeoJSONLike;
  landCost?: number;
  /**
   * Obstacles in pixels, or a function of `project`, from longitude and latitude to pixels
   * (null when clipped, or without a projection), and of Plot's `scales`, whose `x` and `y`
   * take a chart's data to pixels: the line of a connected scatterplot, the points left unnamed.
   */
  obstacles?: Obstacle[] | ((project: (lon: number, lat: number) => Point | null, scales: PlotScales) => Obstacle[]);
  /** Radius of the symbols without an `r` channel, in pixels: 3 for Plot's default dots. Defaults to 0. */
  r?: number;
  /** Height of a label, in ems of its font size. Defaults to 1.2. */
  lineHeight?: number;
  /**
   * Also try a name of several words on two lines, at a little extra cost: `true` for every
   * label, `false` for none. By default only the names of polygons (a `geometry` channel), which
   * then fit in their area more often.
   */
  wrap?: boolean;
  /**
   * Extra cost of the form of a `short` channel, in the units of a leader's cost (8, plus 2 a
   * label height of length). Default 20: rather than a leader longer than 6 label heights. 10
   * sets it instead of almost any leader, as an atlas would; 100, only before hiding or overlapping.
   */
  shortCost?: number;
  /** Every label `required`, for a blank base map. A `mode` channel wins. */
  required?: boolean;
  /**
   * Every label dodged to this side of its anchor, moved only up or down: the names at the ends
   * of the lines of a chart, with `Plot.selectLast`. They may go into the side margins of the plot.
   */
  dodge?: 'left' | 'right';
  /** Leaders: stroke and width. Default `currentColor`, 0.5. */
  leaderStroke?: string;
  leaderWidth?: number;
  /**
   * Called with the result of each render, e.g. to keep it as the next `previous`, and with the
   * labels as the engine got them (anchors, sizes, symbols, in pixels), to look at the result.
   */
  onPlace?: (result: PlacementResult, labels: LabelInput[]) => void;
  /**
   * Show what to look at: overlapping labels in red, and at the anchor of each hidden label a
   * red cross when it was `blocked` (obstacles, bounds), a red ring when other labels took
   * its room, with a dashed line to each of them. A `<title>` names it and says why.
   */
  debug?: boolean;
}

const SVG = 'http://www.w3.org/2000/svg';
const LAND_COST = 2.5;
/** Extra cost of the `short` form: more than a leader of up to 6 label heights, less than a longer one. */
const SHORT_COST = 20;

/**
 * What the `placeText` marks of a plot have set so far, by its svg: their names, leaders and
 * symbols, obstacles for the marks drawn after them. Plot draws its marks in order: the first wins.
 */
const placedIn = new WeakMap<object, Map<Render, Obstacle[]>>();

/** A `render` function for `Plot.text` that places the labels instead of writing them at their anchors. */
export function placeText(options: PlotPlacementOptions = {}): Render {
  const { land, landCost = LAND_COST, obstacles, r: radius = 0, lineHeight = 1.2, wrap, shortCost = SHORT_COST, required, dodge, leaderStroke = 'currentColor', leaderWidth = 0.5, onPlace, debug, ...place } = options;
  // Every symbol Plot draws blocks the other labels, however small: a name over a dot hides a datum.
  const symbolObstacles = { hardMinRadius: 0, ...place.symbolObstacles };
  // And a name nearer another dot than its own misreads one: hidden rather.
  const ambiguity = { hide: true, ...place.ambiguity };
  const render: Render = (index, scales, values, dimensions, context, next) => {
    const g = next(index, scales, values, dimensions, context);
    const texts = g ? [...g.children].filter((e): e is SVGTextElement => e.tagName === 'text') : [];
    if (!g || !values.x || !values.y || texts.length !== index.length) return g;
    const doc = context.document;
    const svg = context.ownerSVGElement;
    const attr = (name: string, fallback: string) => g.getAttribute(name) ?? svg?.getAttribute(name) ?? fallback;
    const family = attr('font-family', 'system-ui, sans-serif');
    const weight = attr('font-weight', 'normal');
    const size = parseFloat(attr('font-size', '10'));
    const measure = measurer(doc);
    const projection = context.projection;

    // Lines as Plot set them (tspans for a text with line breaks), and its line height, in ems.
    const lines = texts.map(textLines);
    const step = plotLineHeight(texts);
    // The other layouts of each text, on two lines then three, then its short form: their lines.
    const broken: string[][][] = [];
    // The key `previous` finds a label by: a filtered mark (a year of a series) changes the data
    // index of each row, not its text.
    const named = lines.map((l) => l.join(' '));
    const ids: (string | number)[] = values.id
      ? Array.from(index, (i) => String(values.id![i]))
      : new Set(named).size === named.length
        ? named
        : Array.from(index);

    // Plot's index is a typed array: map it into a plain one.
    const labels: LabelInput[] = Array.from(index, (i, k) => {
      const el = texts[k];
      const fontSize = parseFloat(el.getAttribute('font-size') ?? '') || size;
      const font = `${weight} ${fontSize}px ${family}`;
      const r = values.r ? values.r[i] : radius;
      // A polygon named by a `geometry` channel: inside its outline, or outside it, never across.
      const geometry = values.geometry?.[i];
      const rings = geometry && projection ? projectRings(geometry, projection) : [];
      const symbol: LabelInput['symbol'] = rings.length ? { type: 'polygon', rings } : r > 0 ? { type: 'circle', radius: r } : undefined;
      const own = lines[k];
      const height = (n: number) => fontSize * (lineHeight + (n - 1) * step);
      const splits = own.length === 1 && (wrap ?? rings.length > 0) ? [2, 3].map((n) => breakLines(own[0], n, (t) => measure(t, font, fontSize))).filter((b) => b !== null) : [];
      const short = values.short?.[i];
      const abbr = short == null || short === '' || String(short) === own.join(' ') ? null : String(short);
      broken[k] = [...splits.map((b) => b.lines), ...(abbr ? [[abbr]] : [])];
      // Each line more costs a little more; the short form, more than a short leader.
      const layouts = [
        ...splits.map((b, n) => ({ width: b.width, height: height(b.lines.length), cost: 0.5 * (n + 1) })),
        ...(abbr ? [{ width: measure(abbr, font, fontSize), height: height(1), cost: shortCost }] : [])
      ];
      return {
        id: ids[k],
        x: values.x![i],
        y: values.y![i],
        width: Math.max(...own.map((t) => measure(t, font, fontSize))),
        height: height(own.length),
        layouts: layouts.length ? layouts : undefined,
        symbol,
        // The largest first: by radius, or by area for polygons.
        priority: values.priority ? values.priority[i] : values.r ? values.r[i] : rings.length ? ringsArea(rings) : 0,
        mode: values.mode ? values.mode[i] : required ? 'required' : undefined,
        dodge
      };
    });

    const project = projector(projection);
    const all: Obstacle[] = typeof obstacles === 'function' ? obstacles(project, (scales ?? {}) as PlotScales) : [...(obstacles ?? [])];
    // The names of the other text marks of the plot, drawn before this one: a mark drawn again
    // (by an interaction) leaves out what it set itself the time before.
    const others = svg ? (placedIn.get(svg) ?? new Map<Render, Obstacle[]>()) : null;
    if (svg && others) placedIn.set(svg, others);
    for (const [mark, set] of others ?? []) if (mark !== render) all.push(...set);
    if (land && projection) {
      const rings = projectRings(land, projection);
      if (rings.length) all.push({ type: 'polygon', rings, soft: true, cost: landCost }, ...rings.map((ring): Obstacle => ({ type: 'line', points: [...ring, ring[0]], soft: true })));
    }
    const { width, height, marginTop, marginRight, marginBottom, marginLeft } = dimensions;
    // Names at the ends of lines go into the side margins, which Plot leaves for them.
    const bounds: [number, number, number, number] = dodge ? [0, marginTop, width, height - marginBottom] : [marginLeft, marginTop, width - marginRight, height - marginBottom];
    const result = placeLabels(labels, { ...place, symbolObstacles, ambiguity, bounds, obstacles: all });
    onPlace?.(result, labels);
    if (others) {
      const set: Obstacle[] = [];
      result.labels.forEach((p, k) => {
        const l = labels[k];
        if (l.symbol?.type === 'circle') set.push({ type: 'circle', x: l.x, y: l.y, radius: l.symbol.radius });
        if (!p.visible || !p.box) return;
        const [x0, y0, x1, y1] = p.box;
        if (p.leader) set.push({ type: 'rect', box: p.box }, { type: 'line', points: p.leader });
        else {
          // With the gap that ties a name to its symbol: no leader of another mark through it.
          const r = l.symbol?.type === 'circle' ? l.symbol.radius : 0;
          const [dx, dy] = [(x0 + x1) / 2 - l.x, (y0 + y1) / 2 - l.y];
          const d = Math.hypot(dx, dy) || 1;
          const [ex, ey] = l.symbol?.type === 'polygon' ? [x0, y0] : [l.x + (dx / d) * r, l.y + (dy / d) * r];
          set.push({ type: 'rect', box: [Math.min(x0, ex), Math.min(y0, ey), Math.max(x1, ex), Math.max(y1, ey)] });
        }
      });
      others.set(render, set);
    }

    const out = doc.createElementNS(SVG, 'g');
    const leaders = doc.createElementNS(SVG, 'g');
    leaders.setAttribute('fill', 'none');
    leaders.setAttribute('stroke', leaderStroke);
    leaders.setAttribute('stroke-width', String(leaderWidth));
    const marks = doc.createElementNS(SVG, 'g');
    marks.setAttribute('fill', 'none');
    marks.setAttribute('stroke', 'red');
    out.append(leaders, g, marks);
    result.labels.forEach((p, k) => {
      const el = texts[k];
      if (!p.visible || !p.box) {
        el.remove();
        return;
      }
      // Centered on its box, with Plot's own middle baseline.
      el.setAttribute('transform', `translate(${p.x},${(p.box[1] + p.box[3]) / 2})`);
      setLines(doc, el, p.layout > 0 ? broken[k][p.layout - 1] : lines[k], step);
      el.setAttribute('text-anchor', p.textAnchor);
      if (debug && p.overlapping) el.setAttribute('fill', 'red');
      if (p.leader) {
        const path = doc.createElementNS(SVG, 'path');
        path.setAttribute('d', 'M' + p.leader.map((q) => q.join(',')).join('L'));
        leaders.append(path);
      }
    });
    // What to look at: the overlapping texts in red, marks at the hidden labels' anchors.
    if (debug)
      for (const m of debugMarks(labels, result, { names: texts.map((t) => t.textContent ?? ''), size: 3 })) {
        if (m.kind === 'overlapping') continue;
        const e = doc.createElementNS(SVG, 'path');
        e.setAttribute('d', m.d);
        if (m.kind === 'by') {
          e.setAttribute('stroke-dasharray', '2,2');
          e.setAttribute('stroke-width', '0.5');
        }
        const title = doc.createElementNS(SVG, 'title');
        title.textContent = m.title;
        e.append(title);
        marks.append(e);
      }
    return out;
  };
  return render;
}

/** The lines of a text as Plot wrote it: its tspans, or its text. */
function textLines(el: SVGTextElement): string[] {
  const spans = [...el.children].filter((e) => e.tagName === 'tspan');
  if (spans.length) return spans.map((t) => t.textContent ?? '');
  // Without the <title> Plot adds to a clipped text.
  const text = el.textContent ?? '';
  const title = [...el.children].find((e) => e.tagName === 'title')?.textContent;
  return [title && text.endsWith(title) ? text.slice(0, -title.length) : text];
}

/** Plot's line height, in ems, from the second line of a text it broke: 1 by default. */
function plotLineHeight(texts: SVGTextElement[]): number {
  for (const el of texts) {
    const dy = [...el.children].filter((e) => e.tagName === 'tspan')[1]?.getAttribute('dy');
    if (dy?.endsWith('em')) return parseFloat(dy) || 1;
  }
  return 1;
}

/**
 * The breaks into `n` lines that give the narrowest text, or null without that many places to
 * break: between words, or after a hyphen, which stays at the end of its line (Alpes-de- /
 * Haute-Provence).
 */
function breakLines(text: string, n: number, measure: (t: string) => number): { lines: string[]; width: number } | null {
  const t = text.trim();
  // Where a line may end, and where the next one starts.
  const cuts: [end: number, start: number][] = [];
  for (let k = 1; k < t.length - 1; k++) {
    if (t[k] === ' ' && t[k - 1] !== ' ') cuts.push([k, k + 1]);
    else if (t[k - 1] === '-' && t[k] !== ' ' && k > 1) cuts.push([k, k]);
  }
  if (cuts.length < n - 1) return null;
  let best: { lines: string[]; width: number } | null = null;
  const pick = (from: number, chosen: [number, number][]) => {
    if (chosen.length === n - 1) {
      const bounds = [[0, 0], ...chosen, [t.length, t.length]];
      const lines = chosen.concat([[t.length, t.length]]).map(([end], k) => t.slice(bounds[k][1], end).trim());
      if (lines.some((l) => !l)) return;
      const width = Math.max(...lines.map(measure));
      if (!best || width < best.width) best = { lines, width };
      return;
    }
    for (let c = from; c < cuts.length; c++) pick(c + 1, [...chosen, cuts[c]]);
  };
  pick(0, []);
  return best;
}

/** Write the lines into the text, centered on its middle, as Plot sets a middle line anchor. */
function setLines(doc: Document, el: SVGTextElement, lines: string[], step: number): void {
  const title = [...el.children].find((e) => e.tagName === 'title');
  if (lines.length === 1) {
    el.textContent = lines[0];
    el.setAttribute('y', '0.32em');
  } else {
    el.textContent = '';
    el.removeAttribute('y');
    lines.forEach((line, n) => {
      const span = doc.createElementNS(SVG, 'tspan');
      span.setAttribute('x', '0');
      if (n === 0) span.setAttribute('y', `${0.32 - ((lines.length - 1) * step) / 2}em`);
      else span.setAttribute('dy', `${step}em`);
      span.textContent = line;
      el.append(span);
    });
  }
  if (title) el.append(title);
}

/** Text width through a canvas, or an estimate where there is none (server-side rendering). */
function measurer(doc: Document): (text: string, font: string, size: number) => number {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = doc.createElement('canvas').getContext('2d');
  } catch {
    ctx = null;
  }
  return (text, font, size) => {
    if (!ctx) return text.length * size * 0.6;
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}

/** From longitude and latitude to pixels through the projection's stream, null when clipped. */
function projector(projection: PlotContext['projection']): (lon: number, lat: number) => Point | null {
  return (lon, lat) => {
    if (!projection) return null;
    let p: Point | null = null;
    const stream = projection.stream({ point: (x, y) => (p = [x, y]), lineStart() {}, lineEnd() {}, polygonStart() {}, polygonEnd() {} });
    stream.point(lon, lat);
    return p;
  };
}

/** Rings of the polygons, projected, resampled and clipped as Plot draws them. */
function projectRings(geo: GeoJSONLike, projection: NonNullable<PlotContext['projection']>): Point[][] {
  const rings: Point[][] = [];
  let ring: Point[] | null = null;
  const stream = projection.stream({
    point: (x, y) => ring?.push([x, y]),
    lineStart: () => (ring = []),
    lineEnd: () => {
      if (ring && ring.length > 2) rings.push(ring);
      ring = null;
    },
    polygonStart() {},
    polygonEnd() {}
  });
  const polygon = (coordinates: number[][][]) => {
    stream.polygonStart();
    for (const r of coordinates) {
      stream.lineStart();
      // Rings are closed in GeoJSON, open in a geo stream.
      for (let k = 0; k < r.length - 1; k++) stream.point(r[k][0], r[k][1]);
      stream.lineEnd();
    }
    stream.polygonEnd();
  };
  const visit = (g: GeoJSONLike | null): void => {
    if (!g) return;
    if (g.type === 'FeatureCollection') for (const f of (g as { features: GeoJSONLike[] }).features) visit(f);
    else if (g.type === 'Feature') visit((g as { geometry: GeoJSONLike | null }).geometry);
    else if (g.type === 'GeometryCollection') for (const h of (g as { geometries: GeoJSONLike[] }).geometries) visit(h);
    else if (g.type === 'Polygon') polygon((g as { coordinates: number[][][] }).coordinates);
    else if (g.type === 'MultiPolygon') for (const p of (g as { coordinates: number[][][][] }).coordinates) polygon(p);
  };
  visit(geo);
  return rings;
}

/** Area of projected rings, outer rings less holes as d3 winds them. */
function ringsArea(rings: Point[][]): number {
  let sum = 0;
  for (const ring of rings) {
    let a = 0;
    for (let k = 0, n = ring.length; k < n; k++) {
      const [x0, y0] = ring[k];
      const [x1, y1] = ring[(k + 1) % n];
      a += x0 * y1 - x1 * y0;
    }
    sum += a / 2;
  }
  return Math.abs(sum);
}

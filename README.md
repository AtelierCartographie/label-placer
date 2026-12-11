# @ateliercartographie/label-placer

Automatic label placement for **maps** and **charts**, independent of the renderer. Give it anchors, label sizes, symbols, priorities and obstacles. It returns where each label goes, how to align its text, and the leader line that joins it to its feature when it had to move away. Draw the result with SVG, Canvas, WebGL or a map library.

- Ordered candidate positions around point symbols (by default the sides first, right, above, left, below, then the corners), inside a symbol when the label fits, centered on areas.
- Polygons: a label goes wholly inside its polygon, or wholly outside, never across its outline.
- Several layouts per label (one line, two lines...): the engine picks the one that fits.
- Aligned labels: dense clusters in columns beside them or in rows above or below them, callouts along the edges of the map, names at the ends of the lines of a chart.
- No ambiguity: a label avoids spots as close to another symbol as to its own.
- Priorities and a hierarchy of modes: `pinned` (placed by hand), `required` (never hidden), `optional`.
- Obstacles: other symbols, legend, title, any rectangle or circle, lines such as coastlines, filled polygons such as the land or a mask, with hard and soft costs.
- Leader lines with cartographic rules: octilinear routes, a clear buffer around the symbol, and no leader while the label still reads as attached.
- Flush alignment: a label is left-aligned on the right of its feature, right-aligned on the left, centered above or below.
- A deterministic optimizer (ejection chains) on top of a fast greedy pass, and sticky placements across re-runs.

Zero dependencies. Works in any unit (pixels, points, millimetres) and in a Web Worker.

**Created by:** [Thomas Ansart — Atelier de cartographie de Sciences Po](https://www.sciencespo.fr/cartographie/)
**License:** ISC

> Status: early development (0.x). The API may still change between minor versions; see the [changelog](CHANGELOG.md).

## Install

```sh
npm install @ateliercartographie/label-placer
```

ES module and CommonJS builds with their TypeScript types. Three adapters come with it (see Rendering): `@ateliercartographie/label-placer/plot` for Observable Plot, `@ateliercartographie/label-placer/mapshaper` for Mapshaper, `@ateliercartographie/label-placer/maplibre` for MapLibre.

## Quick start

```ts
import { placeLabels } from '@ateliercartographie/label-placer';

const result = placeLabels(
  cities.map((c) => ({
    id: c.code,
    x: c.screenX, // anchor, in your own coordinate space (y down)
    y: c.screenY,
    width: measure(c.name).width, // the box the label occupies, padding and halo included
    height: 11,
    symbol: { type: 'circle', radius: c.radius },
    priority: c.population
  })),
  {
    bounds: [0, 0, width, height],
    obstacles: [{ type: 'rect', box: legendBox }]
  }
);

for (const label of result.labels) {
  if (!label.visible) continue;
  // label.x, label.y, label.textAnchor, label.baseline, label.leader
}
```

## Concepts

### Coordinates

You project, the library places. Anchors, sizes, obstacles and bounds are in your coordinate space, with y pointing down: screen pixels, page points, millimetres. Results are in the same space, and `offset` gives the text point relative to the anchor. An offset survives panning, which translates everything. After a zoom, run the placement again with `previous` so labels keep their positions where they can. Only placements next to the symbol are sticky: a label that needed a leader is placed afresh, so leaders disappear once there is room again.

Lengths you leave undefined default to multiples of the **median label height**, so the defaults hold in any unit.

### Modes and priorities

Labels are placed by mode, then by decreasing `priority`:

| Mode       | Behaviour                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `pinned`   | Placed at `offset` (center of the box relative to the anchor), never moved. An obstacle for others. |
| `required` | Always shown. Moved or given a leader when needed; overlaps only as a last resort (`overlapping`).  |
| `optional` | Hidden when no candidate is free. The default.                                                      |

A `required` label with no free candidate tries one more leader ring, a label height beyond the last one (3h by default). When that fails too, the ejection chains try it like a hidden label, on that farther ring as well, and may push aside any optional label in its way: the mode comes first. Only a required label still without a spot after them overlaps: it takes the spot that covers the least of the hard obstacles (under the box, along the leader, out of the bounds), then the one that overlaps the fewest labels, then the cheapest.

The optimizer never hides a label to show one of lower or equal priority, except an optional one for a required one.

### Spacing

`spacing` keeps clear space between label boxes, and between a leader and the other labels' boxes: air between the names. It thins the dense areas of a map first, where names touched, and leaves isolated names alone; the hierarchy decides which stay. Half a label height is a good start. On Bretagne at 25 % of the names, 0.5 h shows 186 names instead of 239, with 44 leaders instead of 67. Labels stacked in columns or along the margin keep their `gap` between them.

### Candidates

Each movable label tries, in order of cost:

1. `inside` its symbol, when the box fits in it (`inside: false` to disable);
2. `center` for an `area` symbol, cheaper when the label fits in the inscribed circle, or for a `polygon` symbol, wholly inside it: on the anchor, else shifted on a grid of half label heights, up to four across and three along (0.5 per label height), and farther wherever the box fits, found by scanlines a quarter of a label height apart (up to twelve such spots for each layout, a tenth as costly per label height beyond four, so that a label far inside still beats a leader);
3. the `positions` around the symbol, in order of preference (default: `right`, `top`, `left`, `bottom`, `top-right`, `top-left`, `bottom-right`, `bottom-left`: the practice of the Atelier de cartographie, sides before corners);
4. the same positions on farther rings, with a leader line (`leader.rings`, default one and two label heights).

A candidate blocked by a hard obstacle or outside the bounds is discarded. A soft obstacle adds a cost per area covered.

### Layouts

Breaking and measuring text needs the fonts, so it stays with the caller. The caller can give other `layouts` of a label, measured beforehand: on two lines, abbreviated. Each is tried like the main `width` × `height`, at an extra `cost` (default 0.5), and `PlacedLabel.layout` tells which won (0 for the main one, k for `layouts[k - 1]`). Draw the lines flushed by `textAnchor`, within `box`. A label on two lines then fits inside a circle or a polygon where one line would not.

### Polygons

`{ type: 'polygon', rings }` gives an area with its outline, in the caller's units, outer ring and holes alike (even-odd rule). Simplify the outlines: every candidate is tested against every edge of its own polygon.

- Inside, the label is centered on its anchor (a pole of inaccessibility is a good one), or shifted on a grid around it, wholly inside.
- Outside, the positions start where the outline crosses the direction from the anchor. A leader runs into the area, one label height past its outline on its way to the anchor (up to the anchor in a smaller area): stopped on the outline, it would point at the neighbour across the border as well. Only its length outside costs, and each other area it runs across, half the ambiguity cost. Two leaders never run closer than 0.4 label heights alongside each other (their first 0.4 aside, and the leaders of a column), where they would read as one line, or as each other's. A name broken over more lines to fit inside costs 2 more out of its area, where one line reads better. Draw a dot at its inner end (`leader[0]`) to read it as "here".
- Across the outline, a candidate is discarded, but for a name a little wider than its area: up to 40% of it may spill over the neighbouring areas, never over the sea (a label of a coastal département sits on land or at sea, never on the coastline). It costs as much as a side spot next to the area, 6 more for all of it out, and the ambiguity cost for the neighbours under it as a leader does: worse than next to its area, better than far off on a leader. An area takes its spot wholly inside first, and chains may eject a spilling name.
- Each area first takes a spot inside itself, by priority, before any label is set outside its own area: a département too small for its name must not take the room its neighbour needs. Ejection chains never eject a label from inside its own area.
- Outside its polygon, a label next to it must not land in, or across, another label's polygon. It gets a short leader into its area, one label height past the outline, and costs 2 more (4 more again without it, where another leader stands in its way): next to an area, a name reads as its neighbour's as well, all the more as the areas the caller leaves out of the labels (the grey countries of a thematic map) are unknown to the engine. With `leader: false` (on the label, or for all), it has none, and must not lie as close to another polygon as to its own: at sea, a name off the border of two areas, or off its neighbour's coast, names either; it pays the ambiguity cost, in full when as close, less up to the ambiguity margin farther. With a leader to a farther ring it may land on another label's polygon, at a cost: the leader names its feature (small areas, such as the départements around Paris). Once the areas have taken their spots inside, that cost is the ambiguity cost twice over the share of the box on an area named inside, half of it on an area whose name went out, a quarter at least: two names in one area read as the wrong one. Leaders of polygon labels reach two rings farther, out to sea or into an unnamed area.

### Columns

`align: 'columns'` brings order to dense clusters: after the optimizer, the labels of each cluster (three named anchors or more, within 4 label heights of one another, split again when more than ten) are stacked in a column beside it, flushed against a common edge, in the order of their anchors so that their leaders do not cross. The whole cluster goes on the right if it can, else on the left, else split at its median between both sides, else in rows above it, else below it, else only the labels that already needed a leader. The column steps away from the cluster, by 1, 2, 3 up to 20 label heights, until its boxes are clear, out to sea if need be; leaders may cross the cluster's symbols, not labels: a label in the column's way joins it, when it may move and its anchor lies between the cluster and the column. Neighbours whose leaders would cross are swapped, and a label whose leader would be longer than 12 label heights keeps its place. A label that does not fit keeps its place, and hidden labels of the cluster join when they fit; a column holds twenty labels at most. Columns spend a deterministic budget of 1,000 candidate tests per label shown, the most important clusters first. A column is set only when it shows more names, or tidies two labels or more that already needed a leader: labels that fit next to their symbol stay there. Labels inside their symbol, pinned, sticky or forced labels stay where they are. `placement` is `column`.

In rows above or below the cluster, each label starts right over its anchor, with a vertical leader into its start (`textAnchor` is `start`). So that no leader runs through a label, a label is set one row farther than every label to its right whose anchor lies under it; labels that do not overlap share a row. The mirror image, labels ending over their anchors (`end`) and the rightmost farthest, is tried too: the one that keeps the most important label of the cluster nearest comes first, and the other wins only when it shows more labels.

### Group labels

`groups: [{ members, width, height, layouts?, priority?, mode?, leader? }]` names a group too dense to name one by one with one block ("Balkans, du nord au sud : Slovénie, Croatie…"), composed and measured by the caller like any label; `members` are indices in the labels given. After the optimizer, a group with a member left hidden (`mode: 'auto'`, the default) has its members' labels taken off and its block set around their extent, symbols included, with a leader when it has to move away: the candidate that pushes aside the fewest labels, of lower priority only (the block's is that of its most important member by default) and never a required one, then the cheapest. Labels pushed aside move to a free spot if they have one. With no room for the block, the members' labels come back. The hidden labels then take the room the members left. `mode: 'always'` sets the block whenever it fits. `result.groups` tells where each block went; a member named by a block has `group` set to its index and is hidden. Pinned labels and callouts are never members.

A group label is a last resort, close to a photo caption that lists the people in the picture: it reads only if the rendering does its share. Open the block with a title that announces the list ("Balkans, du nord au sud :"), give the members' symbols a mark of their own (an outline, a number), and order the names in a way the reader can follow on the map. Those choices belong to the caller.

### Callouts

`callout: true` (or `'left'`, `'right'`) sets a label in a column along the left or right edge of the bounds, the nearer one by default: boundary labeling, for a few chosen labels, often on several lines (give their measured size). Callouts are stacked in the order of their anchors, as close to their height as the others allow, and joined to their symbol by an orthogonal leader, horizontal from the label then vertical. `callout: 'top'` or `'bottom'` sets it in a row along that edge instead, centered as near over its anchor as the others allow (`textAnchor` `middle`), the leader vertical from the label then horizontal. Neighbours whose leaders would cross are swapped. They are placed first and never moved, like pinned labels, and the others avoid them. `placement` is `margin`.

### Line ends

`dodge: 'right'` (or `'left'`) sets a label beside its anchor, flushed towards it, and moves it only up or down, to clear the other labels dodged to the same side: the names at the ends of the lines of a chart, with no legend. The labels whose boxes share some width are stacked in the order of their anchors, each as close to the height of its anchor as the others allow, a `gap` apart, within the bounds. When an anchor no longer faces its label (moved by more than half its height), the whole stack moves one label height away, aligned, and the moved labels get a straight leader from their anchor. A stack too tall for the bounds sheds its optional labels, lowest priority first (`blocked` stays false: they were crowded out). Dodged labels are placed first and never moved, like callouts, and the others avoid them; they do not avoid the static obstacles. Give bounds that hold them: the right margin of a chart. `placement` is `dodge`.

### Line obstacles

`{ type: 'line', points, soft? }` (coastline, border, river) keeps label boxes off a line; leaders may cross it. A soft line costs `symbolObstacles.softCost` per label height of line under the box.

### Polygon obstacles

`{ type: 'polygon', rings, soft?, cost? }` is filled, by the even-odd rule. Hard, it is a mask: label boxes and leaders keep off it (the gaps of an interrupted projection, the regions beyond a regional map). Soft, a label box over it costs `cost` (default 1, in position-rank units) times the share of the box it covers, and leaders cross it freely. With the land as a soft polygon, the names of coastal places prefer the sea: right on land costs the cost, left at sea its rank, 2. Half on land, a name pays half: give the coastline as a soft line too, so that crossing it costs.

### Legend and title

`placeBlocks(blocks, { bounds, obstacles?, labels?, margin?, positions?, roomCost? })` finds the emptiest spot for page items, before the names: a legend, a title, a scale, an inset map, each `{ id?, width, height, positions? }`. It tries the corners of the bounds, then the middles of their edges (`positions`, in order of preference; by default bottom left, top left, bottom right, top right, then bottom, top, left, right), each slid along its edge by a quarter of the block at a time. A block never covers a hard obstacle nor a point symbol of `labels`, however small, nor a bare anchor: it hides no data. It pays the soft obstacles as a label does (land, coastlines; the areas of polygon labels as land), the room the names need around their anchors (their width on either side, their height above and below; the most important name counts `roomCost`, 4, wholly covered, the last a quarter of it), half a rank per position down the list, and one per slide of its own length. The blocks are placed in turn, each an obstacle for the next, `margin` apart and from the edges. Each result gives its `box`, its `position`, its `cost`, and `overlapping` when no spot was clear. Pass the boxes to `placeLabels` as hard `rect` obstacles. On the demo's Europe, the legend goes top left, out of the Atlantic coast, and all 50 names fit instead of 49.

### Symbols as obstacles

Every label's symbol is an obstacle for the other labels. A symbol drawn without a label (filtered out, or too small to name) is passed as a label with no `width` or `height`: it is never shown, but it is an obstacle and a feature like the others. Symbols at least `symbolObstacles.hardMinRadius` large (default a quarter of a label height) block. Smaller ones only add `symbolObstacles.softCost` per label-height² covered. Making every tiny dot a hard obstacle leaves the largest features of a dense map without a label. A symbol smaller than a raster cell still counts in the cell it sits in.

### Ambiguity

A label next to its symbol is ambiguous when another symbol, or a bare anchor, is as close to it as its own: the reader may attach it to the wrong feature. Such a spot costs `ambiguity.cost` (default 6, in position-rank units), decreasing to nothing for a symbol `ambiguity.margin` (default h/2) farther than the label's own. Symbols under the label are left to the soft cost, and labels with a leader are not concerned: the leader names their feature. The cost is computed once a label has a chance to be shown, so that hidden labels of a dense map cost nothing. Set `ambiguity: { cost: 0 }` to turn it off. With `ambiguity: { hide: true }`, a cost is not enough: an optional point's name is never set next to its symbol where another symbol is as close (one on the same anchor aside), it goes on a leader or is hidden, with `reason: 'ambiguous'` when no spot was left. In a scatterplot, a name nearer another dot than its own misreads the data: it hides 6 of the 103 names on a scatterplot of 392 cars, and all the ambiguous ones.

### Leader lines

`leaderGeometry()` is used for leader candidates and for pinned labels, and is exported for interactive editors:

- No leader while the gap between the symbol and the label box stays under `minGap`.
- The leader starts `symbolGap` away from the symbol's edge.
- `octilinear` (default): a 45° leg out of the symbol, then a horizontal leg into the middle of the facing side, or a vertical leg into the top or bottom edge. Every segment is horizontal, vertical or diagonal.
- `orthogonal`: a vertical leg out of the symbol, then a horizontal one into the middle of the facing side, or the reverse into the top or bottom edge, as on many of the Atelier's maps.
- `straight`: a single segment to the same port.

A leader never crosses another label, another leader, or a hard obstacle, except for a `required` label left with no other way. It keeps off the other hard symbols by `symbolGap`, as off its own: one that grazes a dot seems to point at it. Nor does it run between a symbol and the name set next to it, through the gap that ties them. Across a small (soft) symbol it pays the soft cost of a strip one label height wide. Restrict leaders to the labels that deserve them with `leader: false` on the others.

### Zoom levels

`placeZooms(levels)` places the labels of an interactive map at several zooms, from the most crowded to the roomiest, so that zooming in keeps the names shown and where they were. Each level is `{ zoom?, labels, options }`, projected by the caller at that zoom (anchors, sizes, obstacles, bounds), with the same labels in the same order at every level. A label shown at one level ranks above every other at the next, in its own order, and keeps its place there while it stays free (`previous`): it goes only when no spot is left for it, which a roomier map makes rare, and never overlaps for it. The result gives `levels`, one `PlacementResult` per level, and `minZoom`, the zoom of the first level where each label shows (a tile layer's `minzoom`), or null. On towns around six cities, at four zooms doubling the map: 8 names lost in zooming instead of 29 when each zoom is placed on its own, a third as many moved, 1.4 % fewer names placed in all.

### Budget and determinism

The greedy pass is deterministic. The optimizer runs ejection chains until its `budget.work` (candidate tests, default 40 per label) is spent, so the same input gives the same output on every machine. `budget.timeMs` adds a wall-clock guard that makes the result machine-dependent when it triggers.

## Use cases

The same engine serves maps with opposite aims; the options set the aim.

**A clean map at the first go** (a mapping tool such as Khartis, where every label moved by hand is a cost): fewer names, cleanly placed. Keep labels `optional`, ranked by `priority`, give `spacing` (half a label height) so that dense areas thin first, allow leaders only to the most important labels (`leader: false` on the others, say three quarters of them), give the land as a soft `polygon` obstacle and the coastline as a soft `line`, and offer `layouts` on two lines.

**A blank base map with every name** (France by départements, Europe by countries): all labels `required`, nothing hidden. Offer the layouts a cartographer would use when a name does not fit: two lines, then an abbreviation or a number at a cost above the spots next to the feature and below any leader (8, plus its rank and length): `cost: 10` sets a number only where a leader looms, as in an atlas. On the 96 départements of an A4 page at 10 px, 27 leaders give way to 21 numbers and 6 leaders. A `required` label with no free spot left, even after the ejection chains, tries leader rings farther out (up to 11 label heights beyond the last one, out of the other areas, so at sea) before it overlaps. `result.stats.overlapping` tells whether the page is too small for the text size. On the 50 countries of Europe (Natural Earth 1:110m, A4 page), names alone leave 1 to 4 overlaps from 8 to 12 px, all in the Balkans; with ISO codes as a last layout at cost 10, none from 8 to 10 px: a dozen codes, from Belgium to the Caucasus, for a key beside the map.

**A map made in code** (Observable Plot, R, Mapshaper, a script): the result is read, adjusted and run again. `placeLabels` is deterministic under its work budget, so a change in the data or the options is the only change in the result. Pin what you settled with `mode: 'pinned'` and `offset` (taken from a previous result), pass `previous` to keep the rest where it was, and read the result to find the labels left to look at: `overlapping`, `ring > 0`, and the hidden ones by their `reason`: `bounds` or `obstacles` when every spot falls out of the bounds or on a static obstacle (look at the bounds, the obstacles or the size), `labels` when other labels took its room (look at the priorities, the spacing, the text size): `by` names the labels on its most accessible spot, the ones to lower, or to raise it above. With Observable Plot, `placeText` does all this in a text mark (see Rendering), and `debug: true` marks these labels on the map, a dashed line from each hidden label to the ones in its way. With any other renderer, `debugSVG(labels, result, { names?, size?, bounds? })` draws the same marks as an SVG group (a whole SVG with `bounds`) to lay over the map, each with a `<title>` that names the label and says why it is hidden, and `debugMarks` gives them as path data to draw yourself. With Mapshaper, `labels` writes `lp_visible`, `lp_reason`, `lp_by` (their names), `lp_blocked` and `lp_overlapping` back to the layer, for `-filter`, `-info` or a CSV.

## Rendering

The result uses the vocabulary that SVG, Canvas and deck.gl share: `textAnchor` (`start`, `middle`, `end`) and `baseline` (`top`, `middle`, `bottom`).

**SVG**

```js
const baseline = { top: 'text-before-edge', middle: 'central', bottom: 'text-after-edge' };
for (const l of result.labels.filter((l) => l.visible)) {
  svg.append('text')
    .attr('x', l.x).attr('y', l.y)
    .attr('text-anchor', l.textAnchor)
    .attr('dominant-baseline', baseline[l.baseline])
    .text(names.get(l.id));
  if (l.leader) svg.append('polyline').attr('points', l.leader.join(' ')).attr('fill', 'none');
}
```

**Canvas 2D**

```js
for (const l of result.labels) {
  if (!l.visible) continue;
  ctx.textAlign = { start: 'left', middle: 'center', end: 'right' }[l.textAnchor];
  ctx.textBaseline = l.baseline;
  ctx.fillText(names.get(l.id), l.x, l.y);
  if (l.leader) {
    ctx.beginPath();
    l.leader.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
}
```

**deck.gl**: place in screen space, keep world positions, pass the offset in pixels.

```js
new TextLayer({
  data: rows.filter((d) => placement.get(d.id).visible),
  getPosition: (d) => d.coordinates,
  getPixelOffset: (d) => placement.get(d.id).offset,
  getTextAnchor: (d) => placement.get(d.id).textAnchor,
  getAlignmentBaseline: (d) => ({ top: 'top', middle: 'center', bottom: 'bottom' })[placement.get(d.id).baseline],
  updateTriggers: { getPixelOffset: placementVersion }
});
```

**Observable Plot**: `placeText()`, from `@ateliercartographie/label-placer/plot`, is a `render` function for `Plot.text`. It reads the projected positions, the circles' radii through Plot's `r` scale (a custom `r` channel), the polygons of an optional `geometry` channel (GeoJSON, projected: a name inside its outline or outside it, never across, on two or three lines when that fits it inside) and an optional `priority` channel (else the radius, or the area of the polygon), measures the texts with the mark's font (a text Plot broke over lines by its longest line), places them and draws the leaders. Several text marks of a plot avoid each other: each one's names, leaders and symbols are obstacles for the marks drawn after it, the first one winning. Plot is not a dependency.

```js
import { placeText } from '@ateliercartographie/label-placer/plot';

Plot.plot({
  projection: { type: 'azimuthal-equal-area', rotate: [-12, -53], domain },
  marks: [
    Plot.geo(land),
    Plot.dot(countries, { x: 'lon', y: 'lat', r: 'population' }),
    Plot.text(countries, {
      x: 'lon', y: 'lat', text: 'name', stroke: 'white', paintOrder: 'stroke',
      channels: { r: { value: 'population', scale: 'r' } },
      render: placeText({ spacing: 3, land, debug: true })
    })
  ]
});
```

The names of polygons, inside their outline or outside it, from a `geometry` channel:

```js
Plot.text(states, Plot.centroid({
  text: (d) => d.properties.name,
  channels: { geometry: { value: (d) => d.geometry, scale: null } },
  render: placeText({ required: true, land: nation })
}))
```

Its options are those of `placeLabels` in pixels, without `bounds` (the plot's frame), plus `land` (GeoJSON, projected: names prefer the sea), `obstacles` (in pixels, or a function `(project, scales) => …` of `project(lon, lat)` and of Plot's scales, whose `x` and `y` take a chart's data to pixels: the line of a connected scatterplot, the points left unnamed, which Plot hands no `render`), `r` (the radius without an `r` channel, 3 for Plot's default dots), `required`, `symbolObstacles` (every symbol blocks by default, however small: a name over a dot hides a datum), `ambiguity` (`hide: true` by default: a name nearer another dot than its own misreads one), `wrap` (names of several words also tried on two and three lines, between words or after a hyphen: by default those of polygons only), a `short` channel (a short form of each text, a postal code or a number, set where the full name finds no room nearer than a long leader would take it; `shortCost`, default 20, rather than a leader longer than 6 label heights: 10 prefers it to almost any leader, 100 keeps it for before hiding or overlapping), `dodge` (every label dodged to that side, for `Plot.selectLast` on a line chart, with the side margins in the bounds), `lineHeight`, `onPlace(result, labels)` (keep the result as the next `previous`, which finds each name again by its text, or by an `id` channel when texts repeat, so that a filtered mark, a year of a series, keeps its names in place; the labels are what the engine got, in pixels) and `debug`: overlapping labels in red, a red cross at the anchor of a `blocked` label, a red ring where other labels took the room with a dashed line to each of them, the name and the reason in a `<title>`. `docs/exemple-plot.html` runs it on a map of Europe, on a scatterplot (Gapminder) and on a line chart named at the ends of its lines, each against Plot alone, at the width of the page.

**Mapshaper**: `labels()`, from `@ateliercartographie/label-placer/mapshaper`, is a function for `-run`. It places the labels of the target layer, points or polygons, and returns the commands that draw them in the SVG output.

```sh
npm install mapshaper @ateliercartographie/label-placer

mapshaper -i land.json name=land -style fill='#eef2f5' \
  -i communes.json name=communes -style r='Math.sqrt(births) / 2.5' fill='#e09b35' \
  -require @ateliercartographie/label-placer/mapshaper alias=lp \
  -run target=communes,land '{lp.labels(targets.communes, io, { text: "nom", width: 900, fontSize: 9, bbox: targets.land.bbox, land: targets.land.geojson, spacing: 4, leaders: 0.25, labelStyle: "halo-width=2 halo-color=white" })}' \
  -o map.svg target=*
```

A blank base map of polygons, every name inside its outline or outside it, on two lines or by its code if need be:

```sh
mapshaper departements.json -style fill='#eef2f5' stroke='#9aa7b2' \
  -require @ateliercartographie/label-placer/mapshaper alias=lp \
  -run '{lp.labels(target, io, { text: "nom", width: 900, fontSize: 9, required: true, twoLines: true, short: "code" })}' \
  -o map.svg target=*
```

The labels are placed on the SVG page: `width` and `margin` (pixels) fit `bbox` (projected units, the target layer's by default) to it, and the returned commands start with the matching `-frame`. Point symbols take their radius from the `r` field that `-style r=` writes (or `r`: a number or a field), polygons are labelled at an interior point within their outline. The function writes `lp_visible`, `lp_reason`, `lp_by` (the names in the way of a hidden label), `lp_blocked` and `lp_overlapping` back to the layer, adds a `<layer>-leaders` line layer under a `<layer>-labels` layer of points at their text positions, and styles it with `-labels`: `labelStyle` adds options (`fill`, `halo-width`...), `leaderStyle` styles the leaders. Its other options are those of `placeLabels` in pixels, plus `fontSize`, `fontWeight`, `lineHeight`, `priority` (a field, else the radius), `required` or `mode` (a field), `twoLines`, `short` (a field, at `shortCost`, 10), `leaders` (the share of labels, most important first, that may take a leader), `land` (GeoJSON in projected units, names prefer the sea) and `onPlace`. Text is measured with the metrics of Helvetica and Arial, the fonts the labels name first; the adapter exports that measure, `textWidth(text, fontSize, bold?)`, for scripts in Node. `-require` and `-run` work on the command line, not in the web console: place there, then open the SVG or the layers in mapshaper.org.

**MapLibre**: `mapLabels(points, options)`, from `@ateliercartographie/label-placer/maplibre`, places the names of a GeoJSON point layer (longitude and latitude) at every half zoom from `minzoom` to `maxzoom` with `placeZooms`, and returns two GeoJSON sources, the names and the leaders, and the layers that show them, one symbol and one line layer per zoom placed, MapLibre's own collision off. MapLibre is not a dependency.

```js
import { mapLabels } from '@ateliercartographie/label-placer/maplibre';

const placed = mapLabels(towns, { text: 'name', priority: 'births', r: 'r', minzoom: 7, maxzoom: 12, fontSize: 12, measure, spacing: 2 });
map.addSource('lp-labels', { type: 'geojson', data: placed.labels });
map.addSource('lp-leaders', { type: 'geojson', data: placed.leaders });
for (const layer of placed.layers({ labels: 'lp-labels', leaders: 'lp-leaders', font: ['Noto Sans Regular'] })) map.addLayer(layer);
```

Points are projected in Web Mercator at each zoom (`tileSize` 512). Between two placements the map grows while the text keeps its size: a name next to its symbol is set at its anchor with a `text-offset` in ems (`lp_offset`) and a `text-anchor` (`lp_anchor`), so that it stays next to it; a name with a leader is set at its place on the map with its leader, and drifts with the map by at most 41 % until the next placement (`step`, 0.5 by default; 1 halves the work). Below `minzoom` no name shows; above `maxzoom`, its placement. Each name carries `lp_zoom` and `lp_minzoom`, the first zoom it shows at. The options are those of `placeLabels` in pixels, plus `text`, `fontSize` (12), `lineHeight`, `measure(text, fontSize)` (the metrics of Helvetica and Arial by default: measure MapLibre's glyph font on a canvas instead, as the demo does with Noto Sans), `r` (circle radius in pixels, a number or a property), `priority` (a property, else the radius), `required` or `mode`, `land` (GeoJSON, names prefer the sea) and `obstacles(zoom, project)`. `layers({ labels, leaders, font?, color?, halo?, leaderColor?, id? })` gives the layer specs. `docs/exemple-maplibre.html` places the 1,202 communes of Bretagne from zoom 7 to 12 in about a second, against MapLibre's own placement.

## API

### `placeLabels(labels, options): PlacementResult`

`LabelInput`: `id?`, `x`, `y`, `width`, `height` (both 0 for a symbol without a label), `layouts?` (`[{ width, height, cost? }]`), `symbol?` (`{ type: 'circle', radius }`, `{ type: 'rect', width, height }`, `{ type: 'area', inscribedRadius }` or `{ type: 'polygon', rings }`), `priority?`, `mode?`, `offset?` (pinned), `leader?` (default true), `callout?` (`true`, `'left'`, `'right'`, `'top'` or `'bottom'`), `dodge?` (`'left'` or `'right'`).

`PlaceOptions`:

| Option             | Default (h = median label height)                | Description                                                        |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------------------ |
| `bounds`           | required                                         | `[x0, y0, x1, y1]` labels must stay in                             |
| `obstacles`        | `[]`                                             | `{ type: 'rect', box, soft? }`, `{ type: 'circle', x, y, radius, soft? }`, `{ type: 'line', points, soft? }`, `{ type: 'polygon', rings, soft?, cost? }` |
| `positions`        | sides, then corners                              | candidate positions, by preference                                 |
| `gap`              | `0.2h`                                           | space between a symbol and an adjacent label                       |
| `spacing`          | `0`                                              | clear space between label boxes, and between leaders and boxes     |
| `inside`           | `true`                                           | try the label inside its symbol                                    |
| `symbolObstacles`  | `{ hardMinRadius: 0.25h, softCost: 6 }`          | how label symbols block other labels                               |
| `ambiguity`        | `{ cost: 6, margin: 0.5h }`                      | cost of a spot as close to another symbol as to the label's own    |
| `leader`           | `{ rings: [h, 2h], style: 'octilinear', symbolGap: 0.25h, minGap: 0.5h, baseCost: 8, lengthCost: 2 }` | leader candidates; `false` disables them |
| `areaOverflowCost` | `6`                                              | cost of a centered area label twice too large for its area         |
| `resolution`       | about 10 cells per h                             | raster cells per unit for static obstacles                         |
| `optimize`         | `'chain'`                                        | `'none'` keeps the greedy result                                   |
| `align`            | `'none'`                                         | `'columns'` stacks dense clusters in columns                       |
| `budget`           | `{ work: 40 × labels }`                          | optimizer budget                                                   |
| `previous`         | none                                             | earlier result, matched by `id` (else index)                       |
| `groups`           | none                                             | blocks naming groups of labels (see Group labels)                  |

Costs are in position-rank units: the n-th preferred position costs n.

`PlacedLabel`: `index`, `id`, `visible`, `placement`, `ring`, `layout`, `x`, `y`, `textAnchor`, `baseline`, `offset`, `box`, `leader`, `overlapping`, `blocked` (hidden with no spot clear of the static obstacles and the bounds), `reason` (why a label is hidden, null when shown: `size`, a symbol alone; `group`, named by a block; `bounds`; `obstacles`; `labels`, other labels took its room; `stack`, no room left in its `dodge` stack), `by` and `byGroups` (for `labels`: the labels and the groups' blocks on the spot it would get with the fewest of them in the way), `group`.

`result.stats`: `placed`, `hidden`, `overlapping`, `blocked`, `work`, `timings`.

`PlacedGroup` (in `result.groups`): `index`, `id`, `visible`, `members`, `placement`, `ring`, `layout`, `x`, `y`, `textAnchor`, `baseline`, `box`, `leader`.

### `placeBlocks(blocks, options): PlacedBlock[]`

See Legend and title. `PlacedBlock`: `index`, `id`, `box`, `position`, `cost`, `overlapping`. `DEFAULT_BLOCK_POSITIONS` lists the default positions.

### `placeZooms(levels): ZoomResult`

See Zoom levels. `ZoomLevel`: `zoom?`, `labels`, `options`. `ZoomResult`: `levels`, `minZoom`.

### `debugMarks(labels, result, options?): DebugMark[]` and `debugSVG(labels, result, options?): string`

What to look at in a result: a mark per overlapping label (`overlapping`, its box), per hidden label at its anchor (`blocked`, a cross, when obstacles or the bounds left it no spot; `crowded`, a ring, when other labels took its room) and per label in its way (`by`, a line to its middle). Each `DebugMark` has `kind`, `index`, `d` (SVG path data in your units) and `title` (`Rennes: hidden by Cesson-Sévigné`). Options: `names` (one per label; the ids by default), `size` (half a cross, 0.3 median label heights), and for `debugSVG`, `bounds` for a whole SVG. Labels named by a group's block and symbols without a label get no mark.

### `leaderGeometry({ anchor, symbol?, box, style?, symbolGap?, minGap?, polygonInset? }): Point[] | null`

Into a polygon, the leader starts `polygonInset` past the outline on its way to the anchor (the anchor itself by default).

### `flushAlignment(anchor, box): 'start' | 'middle' | 'end'`

## How it works

1. **Static obstacles** (symbols, page items, lines, filled polygons by scanlines) are rasterized once into coverage counts with summed-area tables, so testing a box costs four lookups. Hard rectangles are also tested exactly.
2. **Candidates** are built for each label and filtered against the static obstacles.
3. **Greedy pass**: by mode then priority, each label takes its first free candidate. Placed labels and their leaders go in a uniform grid.
4. **Ejection chains**: a hidden label takes a candidate if the one or two labels in its way can move to free spots, directly or by pushing one more label. A label that cannot move is hidden only if it ranks lower.
5. **Polish**: each label moves to its best-ranked free candidate; hidden labels then take the spots these moves freed.
6. **Groups** (with `groups`): a group with a member left hidden is named by its block instead, pushing aside lower labels if need be; hidden labels then fill the room left.
7. **Columns** (with `align: 'columns'`): dense clusters are stacked in columns, positions solved by isotonic regression (pool adjacent violators) around the anchors' heights, or in rows above or below them, staggered so that vertical leaders run clear. Callouts use the same stacking along the edges, before the greedy pass; hidden labels then take the room the columns left.

### Approach

Most automatic placement tools try to show as many labels as they can. This one aims at a clean result, ready to publish or print, close to what a cartographer or a graphic designer would compose. Its rules come first from the empirical practice of the Atelier de cartographie de Sciences Po, drawn from its published maps and tested figure by figure in the demo page: the order of positions around a symbol (inside, then the sides, then the corners), octilinear or orthogonal leaders that appear only when a label no longer reads as attached, columns of aligned names beside dense clusters and callouts in the margin, area names wholly inside or clearly outside, no ambiguity with a neighbouring symbol, and above all fewer names: the hierarchy decides which to keep, and a clean map often shows far fewer than all.

Algorithmic inspirations, none of whose code is reused: Christensen, Marks & Shieber (1995) on point-feature label placement; the FALP and ejection-chain search of QGIS's PAL; MapLibre's sticky anchors and grid index; vega-label's occupancy bitmap; d3-annotation's connectors; Philippe Rivière's *Automated label placement (France)* notebook; Bekos, Kaufmann, Symvonis & Wolff (2007) on boundary labeling.

## Demo

`docs/comment-ca-marche.html` (in French) shows each step on the real engine, embedded in the page. `?zone=normandie`, `?zone=monde`, `?zone=departements` or `?zone=europe` switches its data from Bretagne to the communes of Normandie, the countries of the world (Equal Earth), the 96 départements of metropolitan France, named inside their outline or outside, on one or two lines, with the outline of France as a line obstacle, or the countries of Europe as a blank base map where every name is required. `docs/exemple-maplibre.html` places the communes of Bretagne on a MapLibre map, every half zoom, against MapLibre's own placement. `docs/exemple-plot.html` is a map and a scatterplot made with Observable Plot, through `placeText`, each to compare with Plot alone and at the width of the page, embedded in the page like the engine in the other one: both open from the file system, without a server. A slider sets the share of names to place, the most important first. `docs/hello-label-placer/` is the draft of an Observable notebook, examples of the Plot gallery remade with `placeText`, and `banc.html` there a bench of 15 examples, maps and charts, with Plot and without, at three widths, which counts and circles what hinders the reading of each (a leader between a symbol and its name, or grazing another symbol, a name nearer another symbol than its own, over its area's outline, across another mark's names); it needs a local server (`npx serve docs`).

## Benchmark

`node bench/run.ts [--svg]` places the names of French communes next to proportional symbols of births (INSEE 2018) on an A4 landscape page, with a legend as obstacle. Apple M4 Max, Node 22, one thread:

| Scenario                             | Variant        | Total  | Placed | Top 100 placed | Top 1000 placed | Ambiguous |
| ------------------------------------ | -------------- | ------ | ------ | -------------- | --------------- | --------- |
| Bretagne, 1,202 communes             | greedy         | 16 ms  | 381    | 85 %           | 36.0 %          | 189       |
|                                      | ejection chains| 28 ms  | 406    | 86 %           | 38.4 %          | 190       |
| Bretagne, 100 largest labelled       | greedy         | 6 ms   | 85     | 85 %           |                 | 42        |
|                                      | ejection chains| 6 ms   | 88     | 88 %           |                 | 43        |
| Grand Est + BFC + IdF, 10,066        | greedy         | 62 ms  | 397    | 29 %           | 25.0 %          | 309       |
|                                      | ejection chains| 153 ms | 429    | 29 %           | 27.3 %          | 318       |
| France, 34,734                       | greedy         | 164 ms | 409    | 56 %           | 26.1 %          | 339       |
|                                      | ejection chains| 477 ms | 450    | 56 %           | 28.2 %          | 340       |

*Ambiguous*: labels next to their symbol with another symbol, not under the label, at least as close. Every commune has a symbol, so in these dense scenes a label rarely finds a spot clear of the smallest ones; without the ambiguity cost, Bretagne counts 218 and its 100 largest 50.

The top 100 of the larger scenarios is capped by the Paris area, where the largest communes are too close together for 9 px labels on an A4 page.

## Development

```sh
pnpm install
pnpm test        # vitest: properties on 60 random scenes, placements of the reference scenes
pnpm test -u     # accept the placements a change moved, in test/__snapshots__/placements/
pnpm regress     # draw what moved: bench/out/regress/index.html
pnpm build       # type check, ES and CommonJS builds, declarations
pnpm build:docs  # rebuild the engine embedded in the demo pages (and node scripts/maplibre-data.ts for the MapLibre page's data)
pnpm bench       # place the names of French communes (see Benchmark)
```

A change to the engine that moves a label fails the regression test (`test/regression.test.ts`): the placements of nine reference scenes (Bretagne at A4 in full and with 100 names, Normandie with spacing and columns, the 96 départements as polygons, five random scenes with every feature) are kept as text, one label per line, so that the diff reads label by label. `pnpm regress` draws each scene that changed, the old spot of each label dashed in red, the new one in green, a label gone crossed out; `pnpm test -u` accepts the changes.

The scripts run TypeScript natively: Node 22.18 or later. The demo pages in `docs/` embed their own build of the engine, so that they open without a server: run `pnpm build:docs` after a change to `src/`. The demo page also replays the greedy pass and the ejection chains step by step, and checks that its replay matches `placeLabels`: a change to those passes has to be mirrored in its script.

## Roadmap

**Placement**

- An exact boundary labeling (minimal total leader length without crossings).
- Columns on a world map: Central and Eastern Europe still lack room (Russia, Ukraine and Turkey fill the east); leaders routed around labels rather than taking them along.

**Adapters and rendering**

- Leaflet: the names placed at each zoom with `placeZooms`, as for MapLibre.
- A demo page rendering the same placement with SVG, Canvas and deck.gl.
- Animated transitions: before and after pairs telling the labels that enter, leave or move, for a chart by year.
- An optional `measure()` helper (Canvas, OffscreenCanvas), from the Helvetica and Arial metrics of the Mapshaper adapter.

**API and performance**

- Columnar input and output (typed arrays) for Web Workers.
- A stateful placer for editors: `pin`, `unpin`, incremental updates.

Out of scope: labels along lines and curved labels; breaking and measuring text, left to the caller (see Layouts).

Set aside: an Illustrator script, placing the texts of an `.ai` document. label-placer works upstream, in the tools that make the map (Khartis, Mapshaper, Observable Plot, an R package), where each name still knows its feature: its point, its centroid, its polygon. In an Illustrator document that link is gone. A map made by such a tool is better placed there, before the export. Names set by hand belong to no symbol the script could find for sure, or to none at all (a sea, a region), and the names of polygons have no point to look for. The script would have to guess which text names which feature, which is the link the engine needs most.

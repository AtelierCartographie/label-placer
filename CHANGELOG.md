# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.2] - 2026-12-11

### Fixed

- `placeText`: `previous` found nothing again in a filtered mark (one year of a series), whose rows change their index in the data at each render, and kept no name in place. Each name is now found by its text, or by an `id` channel when texts repeat.

## [0.6.1] - 2026-12-11

### Changed

- `placeText`: the `short` form of a name costs 20 by default, not 100: it is set rather than a leader longer than 6 label heights. On the gallery's map of US state names at 525 px, Pennsylvania and Maryland went out on leaders of up to 150 px over other states; they take their postal code now, and no leader is longer than 61 px. `shortCost: 100` gives back the 0.6.0 behaviour

## [0.6.0] - 2026-12-11

Observable Plot adapter, after remaking examples of the Plot gallery for a notebook, and what a bench of 15 examples at three widths (maps and charts, with Plot and without) showed about reading the result.

### Added

- `ambiguity: { hide: true }`: an optional point's name is never set next to its symbol where another symbol is as close as its own (one on the same anchor aside): it goes on a leader or is hidden, with the new `reason: 'ambiguous'` when no spot was left. On a scatterplot of 392 cars at 960 px, 26 of the 103 names shown were nearer another dot than their own; none are now, for 6 names fewer
- `placeText`: names of polygons are also tried on two lines, then three, between words or after a hyphen (Alpes-de- / Haute-Provence), to fit in their area: North Dakota at 630 px, Rhode Island, Kingston upon Thames. `wrap: true` does it for every name, `wrap: false` for none
- `placeText`: the text marks of a plot avoid each other: the names, leaders and symbols of one are obstacles for those drawn after it, with the gap that ties a name to its symbol. Capitals and state names, or the two ends of a slope chart, in two marks
- `placeText`: a text Plot broke over lines (a `\n` in it) is measured by its longest line, its height by their number
- `placeText`: `onPlace` gets the labels as the engine got them, in pixels, after the result
- `placeText`: a `short` channel gives each text a short form, a postal code or a number, set only where the full name finds no room at all, rather than hide or overlap it. On the gallery's map of US state names, all required, in 10.5 px text on a map 400 to 500 px wide, Rhode Island and Connecticut overlapped, with up to 11 names over others; none do now, 3 to 13 states set as codes. `shortCost` (default 100, after every leader) sets it earlier: 10 prefers it to a leader, as an atlas would

- `placeText`: a `geometry` channel (GeoJSON, projected with the plot's projection) names polygons, inside their outline or outside it, never across, as `Plot.text(states, Plot.centroid({channels: {geometry: {value: (d) => d.geometry, scale: null}}, render: placeText()}))`. Without a `priority` channel, the largest polygons come first
- `placeText`: an `obstacles` function gets Plot's scales as its second argument, `(project, {x, y}) => …`, for the obstacles of a chart: the line of a connected scatterplot, the points left unnamed

### Changed

- A leader never runs between a symbol and the name set next to it, through the gap that ties them: on the map of US state capitals, Cheyenne's leader ran between Denver's dot and its name. Out of 1,202 communes of Bretagne, 4 names fewer
- A leader keeps off the other hard symbols by `leader.symbolGap`, as off its own: one that grazes a dot seems to point at it (1 to 12 on each chart of the bench, 0 or 1 now). The reference scenes keep as many names or more (402 to 412 out of the 1,202 communes of Bretagne, 85 instead of 88 of its 100 largest), with fewer leaders (56 to 48, 66 to 55 in Normandie)
- `placeText`: `ambiguity.hide` defaults to true
- Polygons: 2 to 3 times faster, rings tested only where their bounding box allows: 869 to 326 ms for the names of the 177 countries of the world at 640 px, the same placements
- `placeText`: every symbol blocks the other labels, however small (`symbolObstacles.hardMinRadius` defaults to 0, not a quarter of a label height): Plot's default dots (radius 3 under 11 px text) were soft, and names covered up to 23 of the 50 capitals on the gallery's map of US state capitals at 400 px, none now. `symbolObstacles` gives the engine's threshold back

### Fixed

- `placeText`: `land` was pushed into the caller's `obstacles` array at each render, so that the land piled up in it from one render to the next

## [0.5.0] - 2026-11-02

Polygon labels, after tests in Khartis on Latin America: a name set next to its area points into it.

### Changed

- Polygons: a name set next to its area, out of it, gets a short leader into it, one label height past the outline, and costs 2 more than before (4 more again without it, where another leader stands in its way): next to an area it read as a neighbour's as well, above all a neighbour left out of the labels (the grey countries of a thematic map, unknown to the engine). With `leader: false` it has none, and the ambiguity cost at sea applies as before. More names stay inside their area (68 to 72 on the départements at 600 px)

## [0.4.0] - 2026-11-02

Polygon labels, after tests in Khartis: more names inside their area, fewer leaders, and the
leaders left shorter and less ambiguous.

### Added

- Polygons: a name a little wider than its area may spill over its neighbours, up to 40% of it, never over the sea, rather than go far off on a leader (leaders: 42 to 14 on the départements at 600 px, 12 to 1 on the Europe demo)
- Polygons: a name next to its area, at sea or past a border, pays the ambiguity cost when it lies as close to another area as to its own (a name off the border of two islands, or off a neighbour's coast)
- Leaders: two never run alongside each other closer than 0.4 label heights, but in a column
- `leaderGeometry({ polygonInset })`: into a polygon, the leader starts that far past the outline

### Changed

- Polygons: beyond the grid around the anchor, a label is also tried wherever its box fits in the polygon, in each of its layouts, found by scanlines; fewer leaders (28 to 23 on the 96 départements)
- Polygons: a name with a leader keeps off the areas whose own name is inside them, out to sea or into an unnamed area, its leaders reaching two rings farther (names over a named neighbour: 13 to 9 on the Europe demo)
- Polygons: a leader starts one label height inside the outline rather than at the anchor (a fifth shorter on the départements), costs half the ambiguity cost for each other area it runs across, and a name broken over two lines costs more out of its area

## [0.3.0] - 2026-11-02

### Added

- Property tests: on 60 random scenes mixing every feature, the counts and flags agree, nothing shown and not flagged overlaps, crowds the spacing, crosses a leader, leaves the bounds or lies on a hard obstacle, required and pinned labels are shown, and the result is the same twice, and again with itself as `previous`

- `PlacedLabel.reason`: why a label is hidden (`size`, `group`, `bounds`, `obstacles`, `labels`, `stack`), and `by` and `byGroups`: the labels and blocks on the spot it would get with the fewest of them in the way
- `placeBlocks()`: the emptiest spot for a legend, a title or a scale before the names, along the edges of the bounds, clear of hard obstacles and symbols, as little as can be over soft obstacles and the room the names need; `DEFAULT_BLOCK_POSITIONS`
- `placeZooms()`: labels placed at several zooms, the names shown at one level ranked first and kept in their place at the next, so that zooming in takes few names away and moves few; `minZoom` for each label
- `debugMarks()` and `debugSVG()`: what to look at in a result (overlapping labels, hidden labels with their reasons, lines to the labels in their way), for any renderer; `placeText({ debug })` draws them
- Regression test: the placements of nine reference scenes kept as text, one label per line; `pnpm regress` draws what a change moved, `pnpm test -u` accepts it
- `mapLabels()` (`@ateliercartographie/label-placer/maplibre`): the names of a GeoJSON point layer placed every half zoom with `placeZooms`, as GeoJSON sources for MapLibre's symbol and line layers, names next to their symbol held there by a `text-offset` in ems between placements; `layers()` gives the layer specs
- Demo: `docs/exemple-maplibre.html`, the communes of Bretagne on a MapLibre map from zoom 7 to 12, against MapLibre's own placement
- Demo: the stability figure compares each zoom on its own, `previous` and `placeZooms`, with the names moved and the names lost
- Demo: the legend and the title placed by `placeBlocks`, against a legend fixed bottom left, with the best spot of each position and its cost
- `placeText({ debug })`: the reason in each hidden label's title, and a dashed line to the labels in its way; Mapshaper: `lp_reason` and `lp_by` (their names) written back to the layer

### Fixed

- Hidden labels take the spots that polishing, columns or groups freed: no label is left hidden by nothing
- A required symbol without a label (no size) no longer gets an empty box and a leader to nothing
- A group's block no longer pushes aside a required label, which could then find no room
- Callouts whose anchor lies in their own column or row, or whose symbol reaches the label: a straight leader, or none, instead of one leaving the bounds

## [0.2.0] - 2026-10-30

### Added

- `dodge: 'left' | 'right'`: names at the ends of the lines of a chart, set beside their anchor and moved only up or down to clear each other, in stacks aligned on their anchors, with straight leaders when an anchor no longer faces its label; `placement: 'dodge'`
- `placeText({ dodge })`: every label of a Plot text mark dodged, into the side margins
- Demo: a line chart in `docs/exemple-plot.html`, the life expectancy of fourteen countries named at the ends of their lines, against Plot alone

### Fixed

- Columns, callouts and rows against an edge of the bounds: only the labels in the way move away from it, no longer the whole stack

## [0.1.0] - 2026-10-30

### Added

- `placeLabels()`: greedy placement by mode and priority over ordered candidate positions, then ejection chains under a deterministic work budget
- Candidates inside a symbol, centered on an area, around circle and rectangle symbols, and on farther rings with a leader line
- Static obstacles rasterized into summed-area tables, hard or soft; label symbols as obstacles with a size threshold
- `pinned`, `required` and `optional` modes, and sticky placements through `previous`
- `leaderGeometry()`: octilinear or straight leaders with a symbol buffer and a minimum gap
- `flushAlignment()`: text flushed towards its feature
- Default positions after the Atelier's practice: right, above, left, below, then the corners
- Ambiguity cost: a label avoids spots as close to another symbol as to its own (`ambiguity`)
- Labels with no size stand for symbols without a label: obstacles and features for the others
- `required` labels try one farther leader ring, then overlap where they cover the least of the hard obstacles
- `layouts`: other measured layouts of a label (two lines...), tried at a small extra cost
- `polygon` symbols: labels wholly inside their polygon, or wholly outside it and out of the others
- `line` obstacles (coastlines, borders): they keep label boxes off, not leaders
- `align: 'columns'`: labels of dense clusters stacked in columns beside them, in the order of their anchors
- `callout`: labels set in columns along the left or right edge, with orthogonal leaders
- Columns take along the labels in their way, untangle crossing leaders, reach the sea if need be, within a deterministic budget
- `orthogonal` leader style: a vertical leg out of the symbol, then a horizontal one into the label
- Demo zones: Bretagne, Normandie, the world and the départements (`?zone=`), and a slider for the share of names to place
- Areas take a spot inside themselves before labels from outside; chains never eject a label from inside its own area; a finer grid of inside positions
- `polygon` obstacles, filled: hard, a mask for label boxes and leaders; soft, a cost by the share of the box they cover, so that names prefer the sea
- Demo: the sea rather than the land, with the coastline as a soft line and the regions beyond the map as a mask
- Callouts along the top or bottom edge (`callout: 'top'`, `'bottom'`), centered over their anchors, with leaders vertical from the label
- Columns in rows above or below a cluster when neither side has room: labels start (or end) over their anchors, with vertical leaders into their start (or end), staggered so that no leader runs through a label
- Demo: a cluster whose sides can be walled off, to see a column, the halves, then rows above or below; callouts on all four edges
- `spacing`: clear space between label boxes, and between leaders and boxes, to thin the dense areas first; demo: a slider on the opening map
- `groups`: one block naming a group too dense to name one by one, set around its members' extent when one of them is left hidden (or always), pushing aside lower labels if need be; `result.groups`, `PlacedLabel.group`
- Demo: group labels (around Rennes, Rouen, the petite couronne, the western Balkans)
- Required labels the greedy pass leaves without a spot go through the ejection chains, which may push aside optional labels, before being forced to overlap: all 96 départements at 9 to 12 px with no overlap instead of 1 to 3
- README: use cases, a clean map at the first go, a blank base map with every name, a map made in code
- Demo: a bar with the zone and the sommaire always at hand; on the départements, every name required, and their number where a name would need a leader
- A required label with no free spot after the chains tries leader rings farther out, up to 11 label heights more and out of the other areas, before overlapping
- Leaders of polygon labels run into the area up to the anchor, not to the outline, which a neighbour shares; only the length outside costs
- Demo: Europe by country (`?zone=europe`), a blank base map where every name is required, the microstates as points, ISO codes as a last layout, a dot at the inner end of the leaders into areas
- `PlacedLabel.blocked` and `stats.blocked`: a hidden label with no spot clear of the static obstacles and the bounds, told from one crowded out by other labels
- `placeText()` (`@ateliercartographie/label-placer/plot`): an Observable Plot `render` function for text marks, with the land as GeoJSON, `onPlace` and a `debug` view of the labels left to look at
- Demo: `docs/exemple-plot.html`, the countries of Europe and a Gapminder scatterplot drawn with Observable Plot, each against Plot alone, at the width of the page, the scatterplot by year with `previous`
- `labels()` (`@ateliercartographie/label-placer/mapshaper`): a Mapshaper `-run` function that places the labels of a point or polygon layer on the SVG page and returns the `-frame`, `-i` and `-labels` commands that draw them, leaders as a line layer; text measured with the metrics of Helvetica and Arial
- Package: public npm metadata, the CHANGELOG in the tarball, `pnpm build:docs` to rebuild the engine embedded in the demo pages
- Benchmark on French communes

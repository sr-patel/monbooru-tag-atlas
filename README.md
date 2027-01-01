# Tag Atlas

An interactive map of how tags co-occur across a Monbooru gallery, as a Monbooru plugin (plugin contract 2). Every tag in the current gallery becomes a node, every pair of tags that keep showing up on the same images becomes a line, and the network is laid out by community so related themes sit together. Click a tag to see its strongest connections and its images; click a line to see the images that carry both tags.

It is a recreation of Kiwi's Tag Atlas for Monbooru: the scoring, sparsification, community detection, layout, canvas renderer, focus dimming and the Filters/toolbar/item-drawer design follow Kiwi Photo Library v1.4.0 (see [Attribution and license](#attribution-and-license)).

![Tag Atlas loaded inside Monbooru](artifacts/01-loaded.png)

## Install

- **From the registry:** once the plugin is listed, monloader's Registry page installs it in one click. Then enable it in Monbooru.
- **By hand:** copy `plugin.toml`, `tag-atlas.exe` (Windows) or `tag-atlas` (Linux), `LICENSE` and this `README.md` into `<monbooru>\plugins\tag-atlas\`. The folder must be named `tag-atlas` and the program must stay next to `plugin.toml`.

Then open Monbooru, go to **Settings → Plugins**, check what the plugin may do, where it appears and the command Monbooru will run, and press **Enable** on **Tag Atlas** (plugin id `tag-atlas`). Enabling starts the plugin; disabling it again releases the program so it can be replaced.

**Tag Atlas** now appears in the top menu and opens at `/p/tag-atlas/atlas/`. Inside the page, the plugin talks to Monbooru only through its own mounted endpoints under `/plugins/tag-atlas/atlas/<gallery>/`, so the browser needs no API token.

On other platforms build the program yourself with Go 1.25 or newer (pure Go, no C compiler needed):

```sh
go build -o tag-atlas .
go vet ./...
go test ./...
```

The templates and static assets are embedded in the binary (`go:embed templates static`). After editing anything under `templates/` or `static/`, rebuild the program and redeploy it; the browser never reads those files from disk. `plugin.toml` uses `./tag-atlas.exe` on Windows and `./tag-atlas` elsewhere. See `SHIPPING.md` for the release checks and how a version is listed in the registry.

The plugin requests one grant: `read`. It never writes to the library.

## Use

The graph opens with **Balanced** tags and **Balanced** links and fits itself to the window.

- **Nodes** are tags. Bigger circles are tags with more items, colours are communities (groups of tags that tend to appear together), and the number of items is in the tooltip. Hover a node to highlight its neighbourhood and dim everything else.
- **Lines** are co-occurrences. A thicker line means more images carry both tags. Hover a line to see its shared count on the pill above the line, with the pair named in the tooltip.
- **Drag** a node to move it (the simulation lets go when you drop it), drag the background to pan, scroll to zoom, and click empty background to clear the selection.
- **Click a tag** to open the drawer on the right: the strongest connections as chips, then the tag's photos. Clicking a chip turns the drawer into that pair's view.
- **Click a line** to open the same drawer for the pair: how many images carry both tags, and those images.
- **Drawer buttons**: **Compact** and **Expanded** switch the drawer size (Expanded is taller and wider), **Close** dismisses it, and the header links leave the atlas: **Browse tag** and **Open in gallery** open Monbooru's search for the tag (or for both tags of a pair). Photo thumbnails open the image page. More photos load automatically as you scroll, with a **Load more** button as the fallback.
- **Search** (`Jump to a tag…`) filters the tags in the graph. **Enter** selects the highlighted tag and pans to it, **↑**/**↓** move through the matches, **Esc** closes the list or clears the search.
- **Filters** toggles the settings panel:
  - **Tags to show** — how much of the library to map, sized as a share of the tags the atlas can draw rather than a fixed count: **Core** (5% of the mappable tags, at least 10), **Balanced** (12%, at least 20), **Detailed** (25%, at least 30), **Broad** (50%, at least 40) or **Everything** (100%). The totals never exceed 650 nodes, and a tag is only included when it also meets the step's minimum item count (12, 6, 4, 2 and 1 respectively). Because the share is resolved against the current gallery, a library with 45 mappable tags gets 10, 20, 30, 40 and 45 tags for the five choices, while a library with 1,000 tags gets 50, 120, 250, 500 and 650. The line under the buttons states the real numbers for your library (for example, "up to the top 20 of 45 tags"). Changing it asks the server for a new graph.
  - **Links per tag** — how many lines survive per tag: **Strongest** (4 per tag, higher score threshold), **Balanced** (6), **More links** (8, lower threshold). The line under the buttons states the rule. This also asks for a new graph.
  - **Min images in common** — hide lines where fewer than N images carry both tags, 1 to 50; the scale under the slider shows the current range and the hint states the rule. It starts at 2. This filters the graph already loaded; no request is made.
  - **Tag labels** and **Cross-group bridges** — show or hide tag names on the canvas and the weaker lines that connect different communities. Bridges off is usually calmer; the header counts update to match what is actually drawn.
  - **[reset]** — restores the defaults (Balanced tags, Balanced links, min 2, labels and bridges on). It is dimmed while nothing differs from the defaults.
- **Toolbar**: **Pause/Resume physics**, **Re-energize** the force layout, **Zoom in**, **Zoom out**, **Fit** to view, and **Refresh** (fetches fresh data, bypassing the caches). When the canvas has keyboard focus, `+`/`=` zoom in, `-` zooms out, `0` fits, and `Esc` clears the selection.
- **Info button** (ⓘ, bottom-left) opens a short legend above the button (thicker lines mean more shared images, click a line or tag to see its images, drag to move nodes, pan or zoom, Esc clears the selection). It starts closed; click the button again, click elsewhere, or press **Esc** to close it.
- The header shows how many tags and lines are actually visible (for the sample gallery, `20 tags · 62 links` with the default Balanced choice). The same numbers are what the Filters operate on.

Choices for tags to show, links per tag, tag labels, cross-group bridges and the drawer size are remembered in `localStorage` under `monbooru-tag-atlas:settings`; min images in common resets to 2 on reload. While the tab is visible the graph quietly re-checks its data every 5 minutes; cached data is reused until it expires.

## How the graph is built

Everything is computed on the plugin's server from the current gallery's images and is deterministic: the same library and options always produce the same graph.

1. The gallery is walked twice. The first pass counts items per tag and total items; the second counts co-occurrences for the 650 most frequent tags and keeps at most 50,000 candidate pairs. (This mirrors Kiwi's two-pass `useTagCoOccurrences`.)
2. Each pair is scored from how often the two tags share an image relative to how often each appears on its own (PMI/NPMI), how strong the raw shared count is, and how well the two tags overlap (cosine/overlap). One-off coincidences are discounted so a single image cannot create a relationship.
3. Mega-tags — tags that appear on more than 35% of the library and would otherwise connect to everything — are pruned from the neighbourhood step.
4. Every tag keeps its strongest `maxDegree` connections above `minScore`, which sparsifies the graph to the density you picked.
5. Communities are found with a Louvain-style modularity pass (up to 12 groups), including a deterministic fallback that splits or merges small groups.
6. Nodes are placed with a golden-angle spiral inside each community, communities are packed around the centre, and the force simulation refines positions from there. Convex hulls wrap each community.

Graph options accepted by the API keep Kiwi's names and defaults: `minTagCount=10`, `minWeight=2`, `maxNodes=100` (clamped to 650), `megaTagPct=0.35`, `pmiThreshold=0.5`, `minScore=0.12`, `maxDegree=6`. Out-of-range values are clamped rather than rejected.

Two additive options drive the proportional **Tags to show** presets: `scopePct` (0 to 1) makes the node cap `ceil(mappableTags × scopePct)`, raised to `scopeMin` (0 to 650) and limited by `maxNodes`; with `scopePct=0` (the default) the fixed Kiwi `maxNodes` behaviour applies. The plugin's page sends `maxNodes=650` together with each preset's `scopePct` and `scopeMin`, so the cap is always a share of the current library. "Mappable tags" are the non-mega tags among the 650 most-used tags whose co-occurrences were scanned, so the pool never promises more tags than can be drawn. The graph's `stats` reports both pools as `libraryTags` (every distinct tag in the gallery) and `mappableTags` (what the percentage is taken from).

## Data, caches and limits

- **Snapshot** (tag counts, categories, candidate pairs): built by walking the gallery, kept for **10 minutes**. Every graph request for every filter preset reuses it; it is rebuilt only when it expires or on Refresh.
- **Graphs**: built from a snapshot for each exact option set, kept for **30 minutes**, at most **12** graphs in memory (least recently used is dropped). Identical concurrent requests share one build.
- `refresh=1` on the graph endpoint drops the snapshot and the matching graph before rebuilding, so Refresh sees changes to the library immediately.
- The first build for a large library walks every image twice and may take a few seconds; the page shows a loading layer meanwhile.
- The photo drawer fetches **48 images per page** from Monbooru's image search, newest first, and respects the current search visibility Monbooru passes to the plugin.
- No data is stored on disk and nothing leaves the machine.

## Endpoints

All routes live under the plugin page for the current gallery, `/plugins/tag-atlas/atlas/{gallery}/`:

| Route | Purpose |
| --- | --- |
| `GET /` | The atlas page (served in the nav slot iframe). |
| `GET /static/{asset}` | Embedded CSS/JS. |
| `GET /api/graph` | The graph as JSON. Query: `minTagCount`, `minWeight`, `maxNodes`, `scopePct`, `scopeMin`, `megaTagPct`, `pmiThreshold`, `minScore`, `maxDegree`, `refresh=1`. Returns `version, generatedAt, nodes, links, interLinks, clusters, stats, categories`; `stats` includes `libraryTags` and `mappableTags`. |
| `GET /api/images` | Photos for the drawer. Either `tag=<name>&category=<category>&page=<n>` or a pair `a=<name>&ca=<category>&b=<name>&cb=<category>&page=<n>`. Returns `{images, total, page}`; each image is `{id, width, height, file_type, thumbnail, name}`. |

Tags that are not plain general tags are searched as `category:name`; names containing search-syntax characters are wrapped in double quotes with `\` and `"` escaped. The same rule is used for the **Browse tag** / **Open in gallery** links.

## Files

| File | What it is |
| --- | --- |
| `plugin.toml` | Plugin contract 2 manifest: nav slot `atlas`, label **Tag Atlas**, path `/atlas/{gallery}/`, command, `read` grant. |
| `main.go` | Plugin setup, HTTP routes, the page shell, the static asset handler and the `api/images` proxy. |
| `service.go` | Snapshot and graph caches, single-flight building, TTLs, the gallery walk through the Monbooru SDK. |
| `atlas.go` | The ported Kiwi engine: scoring, mega-tag pruning, per-tag top-K pruning, communities, layout, hulls, graph assembly, search-term quoting. |
| `atlas_test.go` | Go tests for determinism, edge scoring, mega-tag pruning, proportional tag scope, min-weight snapshots, option bounds, search quoting and cache keys. |
| `templates/atlas.html` | Page markup: layers, header, search, Filters panel, toolbar, hint bar, drawer mount. |
| `static/atlas.css` | Styles in Monbooru's design language: JetBrains Mono, square corners, 1px borders, surface cards, hard offset shadows; colours come from the host theme variables. |
| `static/atlas-graph.js` | Canvas force-graph engine: quadtree simulation, drawing, hit-testing, pan/zoom, drag, focus dimming, tooltip. |
| `static/atlas.js` | App layer: settings, graph fetching, Filters, search, selection and the photo drawer. |
| `artifacts/` | UI screenshots taken during verification. |
| `SHIPPING.md` | Maintainer notes: release checks, the registry entry and how to publish a version. Not part of the installed plugin. |

## Theme

The page is styled to match Monbooru itself. Text is set in JetBrains Mono (loaded from the host's `/static/shared/jetbrains-mono.woff2` and `jetbrains-mono-bold.woff2`, with a monospace fallback), cards and controls have square corners, 1px borders, surface fills, hard offset shadows and the crimson accent, and dialogs/tooltips carry the accent rule and tinted title bar Monbooru uses. Text and links use `--link` so they stay readable; the accent is used for fills, rings and borders.

Colours come from Monbooru's CSS variables (`--bg`, `--bg-surface`, `--bg-input`, `--border`, `--fg`, `--fg-dim`, `--accent`, `--link`, `--on-accent`, `--error`, `--shadow-block`, `--font-mono`). Inline defaults in the page match Monbooru's dark theme (`#0e0e0e` background, `#9d2235` accent), and `/theme.css` overrides them when another theme (such as the bundled light theme) is active. The graph canvas follows the same variables: its background is the inset `--bg-input` tone with a soft vertical wash from `--bg-surface` at the top, a very faint world-space hairline grid (fine cells, a touch stronger every five cells, with nothing drawn at the intersections so the texture never reads as nodes) and an edge fade towards `--bg`. The grid pans and zooms with the graph, and the grid, flat-circle nodes, edges and labels repaint for dark or light. On a theme change the root toggles `is-light`/`is-dark`, the `--atlas-accent` variable is updated, and the canvas repaints. If `/theme.css` loads later, on focus, on tab visibility change or on a `prefers-color-scheme` change, the page re-reads it.

Inside Monbooru's plugin page the atlas also tidies the host chrome around itself: while it is open, the strip above the frame (the plugin name and the "open in a tab" link) is hidden, and its entry in the top navigation uses the ordinary nav colours with the accent underline instead of the plugin purple. This only applies while the atlas is embedded in the host page; opened directly at `/plugins/tag-atlas/atlas/<gallery>/` nothing else changes.

## Attribution and license

Tag Atlas is a Monbooru plugin recreated from Kiwi's Tag Atlas. The algorithm and behaviour were ported from Kiwi Photo Library v1.4.0 (`kiwi-photo-library`), mainly `src/pages/TagNetworkPage.tsx`, `src/pages/network/TagPhotoPanel.tsx` and `src/hooks/useTagCoOccurrences.ts`.

Kiwi Photo Library is licensed under the GNU General Public License v3.0, and this plugin is distributed under the same license; see `LICENSE`. It is not affiliated with or endorsed by the Kiwi project.

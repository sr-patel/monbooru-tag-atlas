# Tag Atlas

An interactive map of how tags co-occur across a Monbooru gallery, packaged as a Monbooru plugin (contract 2). Each tag is a circle, tags that often appear on the same images are joined by a line, and tags that belong together gather into colour groups. It is a recreation of Kiwi's Tag Atlas and adds **Tag Atlas** to Monbooru's top menu.

![Tag Atlas inside Monbooru](artifacts/01-loaded.png)

## Features

**Hover** — hovering a tag lights up its neighbours and dims the rest, with a tooltip showing its item count and number of connections. Hovering a line names the two tags; the pill on the line shows how many images carry both.

![Hovering a tag](artifacts/02-hover.png)

**Tag panel** — click a tag to see its strongest connections and its images in a side panel. Click a connection to switch to that pair, or follow the links to browse the tag in Monbooru. **Expanded** and **Compact** resize the panel, and more images load as you scroll.

![Selected tag and its images](artifacts/03-node-panel.png)

**Pair view** — click a line (or a connection chip) to see the images that carry both tags.

![Images matching both tags](artifacts/04-link-panel.png)

**Search** — "Jump to a tag…" filters the graph; Enter selects the highlighted tag and opens it, arrow keys move through the matches, and Esc clears.

![Searching for a tag](artifacts/07-search-selected.png)

**Filters** — pick how much of the library to map (Core, Balanced, Detailed, Broad or Everything, sized as a share of your library), how many links each tag keeps, and the minimum images two tags need in common. Toggle tag labels and cross-group bridges, or press [reset] to return to the defaults. The hint under each set of buttons explains the current choice.

![Filters panel](artifacts/08-filters.png)

**Toolbar** — pause or resume the layout, re-energize it, zoom in and out, fit the graph to the window, or refresh the data.

**Drag, pan and zoom** — drag tags to rearrange them, drag the background to pan, scroll to zoom. The ⓘ button in the corner lists the basics.

![Zoomed graph](artifacts/10-zoomed.png)

**Light and dark themes** — the atlas follows Monbooru's theme and repaints when it changes.

![Light theme](artifacts/12-light.png)

**Phones** — the map, filters and image panel adapt to narrow screens.

![Narrow screen](artifacts/14-mobile.png)

## Install

- **From the registry:** install it from monloader's Registry page in one click.
- **By hand:** copy `plugin.toml`, `tag-atlas.exe` (Windows) or `tag-atlas` (Linux), `LICENSE` and `README.md` into `<monbooru>\plugins\tag-atlas\`.

Then open Monbooru, go to **Settings → Plugins** and press **Enable** on **Tag Atlas** (plugin id `tag-atlas`). The plugin asks only to **read** your library and never writes to it. On other platforms build the program with Go 1.25+ (`go build -o tag-atlas .`).

## Attribution and license

GPL-3.0 — see `LICENSE`. The graph model, scoring, layout and interface follow Kiwi Photo Library v1.4.0's Tag Atlas (also GPL-3.0). Maintainer release notes are in `SHIPPING.md`.

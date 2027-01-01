# Tag Atlas

An interactive map of how tags co-occur across a Monbooru gallery. Each tag is a circle, tags that often appear on the same images are joined by a line, and related tags gather into colour groups. It recreates Kiwi's Tag Atlas and adds **Tag Atlas** to Monbooru's top menu.

![Tag Atlas demo: hovering a tag, opening its panel, switching to a tag pair and closing the panel](artifacts/readme/atlas-demo.webp)

## Features

**Hover** — hovering a tag lights up its neighbours and dims the rest, with a tooltip showing its item count and connections. Hovering a line names the two tags; the pill on the line shows how many images carry both.

![Hovering a tag](artifacts/readme/hover.png)

**Tag panel** — click a tag to see its strongest connections and its images in a side panel. Click a connection to switch to that pair, or follow the links to browse the tag in Monbooru. **Expanded** and **Compact** resize the panel, and more images load as you scroll.

![Selected tag and its images](artifacts/readme/tag-panel.png)

**Pair view** — click a line (or a connection chip) to see the images that carry both tags.

![Images matching both tags](artifacts/readme/pair-view.png)

**Search** — "Jump to a tag…" filters the graph; Enter selects the highlighted tag and opens it, arrow keys move through the matches, and Esc clears.

![Searching for a tag](artifacts/readme/search.png)

**Filters** - choose which tag categories are mapped: copyright, character and general by default, with every other category Monbooru defines (artist, rating and so on) one tick away, each showing how many tags it holds. Pick how much of the library to map (Core, Balanced, Detailed, Broad or Everything, sized as a share of your library), how many links each tag keeps, and the minimum images two tags need in common. Toggle tag labels and cross-group bridges, or press reset to return to the defaults. The hint under each set of buttons explains the current choice, and your choices are remembered in this browser.

![Filters panel](artifacts/readme/filters.png)

**Toolbar** — pause or resume the layout, re-energize it, zoom in and out, fit the graph to the window, or refresh the data.

**Drag, pan and zoom** — drag tags to rearrange them, drag the background to pan, scroll to zoom. The ⓘ button in the corner lists the basics.

**Light and dark themes** — the atlas follows Monbooru's theme and repaints when it changes.

![Light theme](artifacts/readme/light-theme.png)

## Attribution and license

GPL-3.0 — see `LICENSE`. The graph model, scoring, layout and interface follow Kiwi Photo Library v1.4.0's Tag Atlas (also GPL-3.0). The screenshot images come from the sample gallery of the [Monbooru demo](https://github.com/monbooru/demo) and were downloaded from Danbooru; they are the work of their respective artists, who retain all rights, appear only to demonstrate the plugin, and are not covered by this license.

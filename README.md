<p align="center">
  <img src="docs/logo.png" alt="Bohlenwegweiser" width="200" />
</p>

# Bohlenwegweiser

Finds Bohlenwege, Moorstege and other boardwalk-like paths using OpenStreetMap
data. Pan and zoom the map; everything in view is drawn and listed.

Live at <https://xaaris.github.io/bohlenwegweiser/>.

Searching runs entirely in the browser against a prebuilt OpenStreetMap dataset.
The refresh builds regional files from Geofabrik extracts; results depend on OSM
coverage and the tags used by local mappers.

## Getting started

Requires Node.js 24 or newer.

```sh
npm install
npm run dev
```

Then open <http://localhost:5173>.

The repository includes a prebuilt `public/boardwalks.json`, so this works
straight away. To refresh it, see [Updating the data](#updating-the-data).

Geolocation only works over HTTPS or on `localhost`, so use the dev server
rather than opening `index.html` directly.

## Commands

| Command             | What it does                                |
| ------------------- | ------------------------------------------- |
| `npm run dev`       | Dev server with hot reload                  |
| `npm run build`     | Type-check, then build into `dist/`         |
| `npm run preview`   | Serve the built output locally              |
| `npm test`          | Run the tests                               |
| `npm run typecheck` | Type-check only                             |
| `npm run lint`      | Lint and check formatting (Biome)           |
| `npm run fix`       | Auto-fix lint and formatting issues         |
| `npm run check`     | Type-check, lint and test together          |
| `npm run data`      | Rebuild the dataset from the Europe extract |

## Updating the data

```sh
npm run data
```

This refreshes Europe. To add or refresh other extracts, run

```sh
node tools/regions.mjs australia-oceania
npm run data:world
```

The second command processes all seven additional extracts sequentially.
Each extract streams twice and Europe alone transfers over 60 GB. Set
`PBF_DIR` to use local files named like `australia-oceania.osm.pbf`.
Run `node tools/regions.mjs` without arguments to reindex existing files.

The generated `src/regions.json` lists only available files, their OSM timestamps
and bounding boxes in 10° longitude strips. These boxes approximate the extent
of matching ways. The browser requests intersecting files, caches each version
and deduplicates OSM way IDs in manifest order. Groups are built independently
per extract, so paths split across borders can still be incomplete. A shared
link without coordinates searches all available files.

GitHub Actions refreshes one region daily at 03:00 UTC, Sunday through Saturday
in the order Europe, Australia/Oceania, North America, South America, Asia,
Africa and Central America. Antarctica is manual only. The workflow accepts
a region for manual runs and publishes successful changes through deploy.yml.
Each refresh rejects empty, future or stale snapshots and way count drops
over 5%. Europe also has a minimum extent check.

A pass over Europe takes tens of minutes, so the builder logs a progress line
once a minute, for example `pass 2/2 (nodes): 12.4 / 35.8 GB (35%), 69 MB/s, about 5 min
left`, and one line per reconnect. That is what to look at in a running
Actions job. The mirror dropped the connection seven times in one local rebuild;
most drops arrive as errors, but a connection that just goes quiet would hang
until GitHub's 6-hour limit, so two minutes without data counts as a drop too.
The job itself stops at 300 minutes.

The 5% floor is well clear of real movement. Rebuilt two weeks after the
committed file, the dataset went from 15,728 ways to 15,797 — a change of
+0.43%. OSM gains boardwalks far faster than it loses them.

Each run reports what actually changed, as a job summary and in the commit
message body: how many ways were added, how many removed, and the resulting way
and group counts. The counts are diffed as **sets of way ids**, not as totals,
because a total hides the churn — that same +69 was 89 ways added and 20
removed, 109 real changes. It goes in the commit message because the diff itself
is one unreadable line of JSON, so `git log` is the only place the change stays
legible once the run's logs expire.

GitHub disables a scheduled workflow after 60 days without repository activity.
If the data stops refreshing, look there first.

To work offline with a previously downloaded extract:

```sh
PBF_DIR=/path/to npm run data
```

Needs Go 1.27 or newer and the Go modules in `go.mod`. `CGO_ENABLED=0` uses the
pure-Go PBF decoder.

## How it works

The code is deliberately small. In rough order of interest:

| File                | Contains                                               |
| ------------------- | ------------------------------------------------------ |
| `src/types.ts`      | The data types. Start here.                            |
| `src/config.ts`     | Tunable values: dataset URL, zoom threshold, list cap. |
| `src/dataset.ts`    | Loads the dataset.                                     |
| `src/boardwalks.ts` | Label, group, sort and clip to view.                   |
| `src/geo.ts`        | Distance maths and number formatting.                  |
| `src/map.ts`        | All Leaflet-specific code.                             |
| `src/main.ts`       | Wires the DOM to the above.                            |

Plus `tools/build-dataset/`, which produces the dataset and decides both what
counts as a boardwalk and which ways belong together.

The data flow is: `boardwalks.json` → `parseWays` → `groupWays` →
`groupsInBounds` → render. Grouping happens once over the whole extract, the
viewport filter runs on finished groups.

### Why a prebuilt dataset

The app used to query Overpass on every search. Measured across five places,
that took a median of 2.9 s, ranging from 0.6 s to a timeout, because public
instances are shared and their load is unpredictable. Racing two mirrors helped
but did not fix it.

For the previous Germany-only dataset, after dropping paths under 25 m the file
held 15,728 ways at 0.57 MB gzipped. The 25 December 2026 Europe snapshot has
89,889 ways in 45,010 groups and is 3.79 MB gzipped.

The dataset is as old as the last rebuild. For boardwalks that is fine.

### The 25 m minimum

Nothing shorter than 25 m is shipped, so the length filter starts there. A 20 m
plank across a ditch is not something anyone travels to see, and leaving them out
halved the earlier Germany download: 1.26 MB to 0.54 MB gzipped.

The filter has to run on assembled groups, not on individual ways. Measured on
the earlier Germany data: the median OSM way is 10 m long and **81% are under 25 m**,
because paths get split into many short segments. Filtering ways individually
would have deleted 725 boardwalks that are over 25 m once joined, losing 60.7 km
of real path.

### Who groups the ways

The builder does, and it writes the answer into the file: every way carries the
id of its group (`c`, the smallest OSM way id in that group). The browser buckets
ways by that field and never decides adjacency itself.

This used to be a second implementation of the same union-find over endpoint
distances, in `src/boardwalks.ts`, that had to be kept in step with `group.go` by
hand. On the earlier Germany dataset, shipping the id instead:

- removes the duplication — the union-find over vertex distances now exists only
  in Go;
- cuts the browser's grouping from 29 ms to 10 ms on the real 15,728 ways;
- costs 25 KB gzipped, 4.5% of the file, measured by stripping the field from the
  same data and re-compressing.

The two were checked against each other before the browser copy was deleted: the
shipped ids reproduced the union-find's 8357 groups **exactly**, with no group
appearing in one and not the other.

The trade-off is that a change to the joining rules needs `npm run data` to take
effect. That was already true of the length filter, which the builder applies.

### Viewport rendering

Every pan and zoom redraws whatever falls inside the visible area, which
is cheap once the dataset is in memory.

Grouping runs **once**, over the whole dataset, and only the finished groups are
filtered to the viewport. Doing it the other way round — filter, then group —
assembled each group from just the ways on screen, so the same boardwalk changed
length as the map moved and could split into two cards. Measured on
`way/18963200`, a 3219 m network of 16 ways: with half of it off screen it
reported 1590 m, and at one clipping it appeared as two entries. Since the length
is the only sort key, the list order moved with the map too.

In the earlier Germany dataset, assembling all 15,728 ways into groups measured
10 ms, once, inside the loading indicator; the per-pan work dropped from re-grouping
(0.5 ms in a village, 1.4 ms over Hamburg) to a bounding-box test per group at
0.1 ms. First load measured 95–119 ms before and about 167 ms after. The map drew
the same number of lines either way — 1016 over Hamburg at zoom 9 — because a
group is only drawn when its box is in view.

Outside the extract's bounding box the app says so. Inside it, the bounding
box does not prove complete coverage, so empty results refer only to the
loaded data.

Below zoom 9 no paths are drawn; the map shows one count bubble per grid cell
instead (`clusterGroups`, cells of `CLUSTER_CELL_PX` on screen, so they halve per
zoom level), and clicking one zooms to its paths. Empty cells get no bubble, so
sea and uncovered regions show the extent of the data. The threshold is
`MIN_ZOOM_FOR_RESULTS` in `src/config.ts`. Measured over Hamburg, the densest area in the Germany data:

| zoom | lines drawn | blocking |
| ---- | ----------- | -------- |
| 10   | 291         | none     |
| 9    | 741         | none     |
| 8    | 2559        | 87 ms    |

So 9 is the lowest level that still pans smoothly. Further out the lines also
overlap into noise, which makes them useless to look at anyway. While zoomed
out, the list shows a short intro with a location button rather than an empty
panel.

The sidebar list is capped at 50 entries (`MAX_LIST_ITEMS`) with a note about
how many more there are; the map still draws all of them. Without the cap,
rendering 837 cards measured 79 ms of layout for a list nobody scrolls through.

### Finding boardwalks

OSM has no single tag for a Bohlenweg, so the dataset builder keeps a way if any
of these apply:

- `bridge=boardwalk` or `surface=wood`
- `boardwalk=yes`, `footway=boardwalk`, `surface=boardwalk`
- only a matching name such as _Bohlenweg_

Three of those tags match almost nothing in Germany — `boardwalk=yes` and
`footway=boardwalk` match zero ways, `surface=boardwalk` matches 4. They stay
because those tags are used elsewhere.

Ways must also be a footpath (`highway=footway`, `path`, ...) or a
`man_made=pier`, which filters out wooden driveways and terraces.

A **name on its own is weak evidence**, because "Bohlenweg" is an ordinary German
street name. So a way that qualifies only through its name is rejected when its
`surface` rules out planks: an asphalt track called Bohlenweg is an address, not a
boardwalk. That dropped 37 ways, all of them streets — 13 `compacted`, 4 each of
`dirt`, `gravel` and `fine_gravel`, 3 `sand`, 3 `concrete`, 2 `asphalt` and so on.

Two deliberate exceptions:

- An **absent** `surface` tag is not contrary evidence, so those ways stay. There
  are 11, such as `way/47591162` (`Bohlenweg`, `highway=track`, no surface).
- Any surface value **mentioning wood** stays, including `woodchips` and compound
  values like `wood;gravel`. Woodchips are not planks, but a `Knüppeldamm` laid
  with woodchips is a real soft-ground path rather than a street address, which is
  what this check is for.

The surface test applies **only** to the name-only path. A way tagged
`bridge=boardwalk` with `surface=compacted` is odd tagging, but the explicit tag
is the stronger signal and it is kept.

Deciding _whether_ a way qualifies happens only in `tools/build-dataset`. The
browser used to repeat those checks as a safety net, but measured against the
real file they dropped 0 of 15,256 ways — a second copy to keep in sync for no
effect. It now only labels what the builder shipped.

### Not everything is a Bohlenweg

The app used to label every result "Bohlenweg". In the earlier Germany dataset,
most groups were not one:

| kind          | label        | groups | median length |
| ------------- | ------------ | ------ | ------------- |
| wooden bridge | _Holzbrücke_ | 3237   | 40 m          |
| wooden path   | _Holzweg_    | 2328   | 83 m          |
| pier or jetty | _Steg_       | 1008   | 63 m          |
| boardwalk     | _Bohlenweg_  | 877    | 81 m          |
| wooden stairs | _Holztreppe_ | 572    | 41 m          |

A 40 m wooden bridge over a stream is not a boardwalk, and neither is a flight of
steps. Each group now carries a `kind`, shown on its card and in the map tooltip.
Nothing is excluded — a 443 m wooden staircase is worth seeing, it just should not
claim to be a Bohlenweg.

`surface=wood` cannot make this distinction: it covers 100% of the bridges, 100%
of the stairs and 97% of the piers. `highway` and `bridge` can, and both were
already in the file, so no new data was needed:

```
man_made=pier              -> Steg          (wins over any bridge tag)
bridge=boardwalk           -> Bohlenweg
highway=steps              -> Holztreppe
bridge=<anything else>      -> Holzbrücke
otherwise                  -> Holzweg
```

163 ways carry both `man_made=pier` and `bridge=*`. The pier wins: a jetty built
as a bridge is still a jetty, and _Steg_ is the more useful word for it.

A group's kind is the one covering most of its **length**, not the most ways.
1577 groups mix kinds, and a 400 m boardwalk with a 20 m bridge in the middle is a
boardwalk; counting ways would let a handful of short segments outvote the thing
you actually walk on. Checked against OSM: Seebrücke Lubmin is 74% boardwalk by
length, the Schwedenlöcher 97% stairs, Neue Seebrücke 69% pier.

This also fixed `titleOf`, which called an unnamed wooden bridge
"Holzweg (unbenannt)" — 2411 groups now read "Holzbrücke (unbenannt)" instead.

A card lists **every** kind the group is made of, longest first: _Moorrundweg
Pietzmoor_ reads "Bohlenweg · Holzbrücke". Kinds under `MIN_KIND_SHARE` (10% of
the group's length) are left out, because a "Holztreppe" pill for 7 m of steps onto
a 400 m boardwalk is noise — in 512 of the 1577 mixed groups every extra kind is
below that floor. The result: 87% of cards show one kind, 12.6% show two, and 58
groups show three or four.

The old _Sicher_ / _Wahrscheinlich_ / _Unsicher_ confidence label is gone. It was
derived from the same tags and had stopped saying anything useful: 8006 of 8022
groups were "Sicher", because `surface=wood` alone earned the top grade. Naming
the structure is the honest version of what it was trying to convey.

The raw OSM tags (`surface=wood`, `bridge=boardwalk`, …) used to be listed as
chips on every card. They made a card 172 px tall, so 1.5 fit on a phone, and
repeated what the kind pill already says in OSM jargon. Cards now show the name,
length and kinds in 77 px; the tags are a click away under "Öffnen in …" → "OpenStreetMap ↗". For the
same reason the status line counts "Treffer", not "Bohlenwege": most results
are bridges.

### Why every line is the same colour

Lines were briefly coloured per kind. That was wrong twice over: there was no
legend, so five colours meant nothing to the reader, and the distinction is
invisible at the zooms people actually use. Measured:

|                                                      |            |
| ---------------------------------------------------- | ---------- |
| groups that are a single kind                        | 80.3%      |
| median minority stretch in a mixed group             | 10.7 m     |
| that stretch at zoom 14, where _Mein Standort_ lands | **1.9 px** |
| minority stretches at least 8 px wide at zoom 14     | 10.2%      |

Colouring per way would have spent the whole colour channel on something usually
too small to see, and when it did show it would read as a rendering artefact. It
would also have broken selection, which recolours a whole group to say "this is
one network" — the idea the whole app is built around.

So the map draws one brown for everything, rust for the selected group, and the
kind goes where there is room for a word: the card, and the tooltip
("Moorrundweg Pietzmoor · Bohlenweg · 2,0 km").

Each line sits on a white outline, because at zoom 9–11 a 5 px brown line on
the pale base map read as a speck. Every outline is added before any line:
Leaflet paints all paths into one SVG in insertion order, and pairing each
outline with its own line made the next way's outline cut joined networks into
dashes. Over Hamburg at zoom 9 this drew 1826 paths with no long task.

Hovering or focusing a card thickens that group's lines in the same brown, so
hover never looks like selection. If the group is under 40 px on screen, a ring
is drawn around it too, since a thicker 10 m bridge is still a dot.

**No dashed lines.** Dashes were tried for bridges and stairs and read as
"uncertain" or "proposed", which is exactly wrong — those are the most explicitly
tagged features in the file. A `6 6` dash on the median way is also a single dot:
the median way is 29 m, which is 5 px at zoom 14.

### Which names count

The builder checks `nameFragments` as case-insensitive substrings throughout the
extract. Most fragments are German or English: a locally named way without a
recognised explicit tag may be missed. Geographic coverage does not mean
complete detection in every language.

The rule for adding a word is that it must name the **structure**, not the
setting. _Bohle_, _Bretter_, _Planke_, _Knüppel_ and _Steg_ describe planks, logs
or a raised walkway. Words that only say where a path goes were measured and left
out:

| candidate     | ways in Germany | walkable, untagged | verdict                                                               |
| ------------- | --------------- | ------------------ | --------------------------------------------------------------------- |
| `Knüppelweg`  | 33              | 8                  | **added** — a corduroy road by definition                             |
| `Plankenweg`  | 10              | 3                  | **added** — planks are in the name                                    |
| `Knüppelpfad` | 1               | 0                  | **added** for symmetry; its one way was already in via `surface=wood` |
| `Holzweg`     | 973             | 72                 | rejected — a timber haul road, and the idiom for the wrong track      |
| `Moorweg`     | 884             | 51                 | rejected — a path through a moor need not be planked                  |
| `Moorpfad`    | 7               | 2                  | rejected — same reasoning                                             |
| `Stegweg`     | 19              | 4                  | rejected — a way _to_ a Steg is not itself one                        |

Adding the three words brought in 11 ways: 8 `Knüppelweg` and 3 `Plankenweg`.
`Knüppelpfad` added none. _Bohlenstraße_ deliberately does not match — a
_Straße_ is a street whatever it is called.

### Grouping

OSM often splits one path into several ways — the median way in the dataset is
just 10 m long. The builder merges any two ways that come within 20 m of each
other. Proximity is the only test.

Proximity is tested between **all vertices**, not just the two endpoints of each
way. OSM routinely splits a way so that one _ends in the middle of another_ — a
side branch off a boardwalk, a jetty off a walkway — and neither endpoint of the
through-way is anywhere near that junction. Comparing endpoints only left **303
networks split** that are one thing on the ground.

Wurzacher Ried is the clearest example: five side branches attach at shared nodes
partway along one 15-vertex way, so its network went from 321 m in 7 sections to
349 m in 12. The five branches were previously an orphan below the 25 m minimum
and were dropped entirely.

Direction is deliberately ignored — a branch meeting a path at a right angle is
still part of the same network, so there is no angle test. Two ways that merely
cross without sharing a vertex are not joined, because OSM models a real junction
with a shared node.

**Names used to block a join** and no longer do. The rule was that two named ways
whose names differ are different paths. It sounded reasonable and was measured to
be the only constraint that ever fired — 137 pairs blocked by names, 0 by the tag
branches beside it — and it was mostly wrong:

```
"Steg West"          <->  "Steg Ost"            two fingers of one jetty
"Strandübergang 17"  <->  "Dünenpromenade"     a crossing onto the promenade
"Quellentalbrücke"   <->  "Zollhausbrücke"      consecutive spans of one crossing
"Baumwipfelpfad"     <->  "Baumwipfelpfad Harz"  one treetop walk
"Parc éco-Pédagogique" <-> "Parc Eco-Pédagogique" the same name, one accent apart
```

Checked seven pairs against the OSM API: five **share a node**, so they are
physically connected and joining them is simply correct. Dropping the rule merged
27 groups. With it gone, `samePath` had nothing left to do and was deleted rather
than left as a function that always returns true.

`layer` looks like it should keep a bridge crossing _over_ a boardwalk separate,
and it is in the raw response. It is not usable: **2472 pairs share an exact
coordinate while differing in layer**, including ways with identical names, because
a ramp onto a bridge legitimately changes layer. A shared node means you can walk
from one to the other, whatever the layer says.

One side effect worth knowing: a group is titled after its lowest-numbered named
way, so the 2.6 km beach network at Grömitz is listed as "Strandübergang 4" even
though it contains eight crossings and two promenades. Not wrong, but not the name
a local would use.

Only vertices in the same or an adjacent grid cell are compared, so grouping all
51,000 candidates stays near-linear: the whole build takes 0.8 s. See
[Who groups the ways](#who-groups-the-ways) for why the browser no longer repeats
this.

## Deploying

The site is static files, so any static host works. A GitHub Actions workflow
(`.github/workflows/deploy.yml`) publishes to GitHub Pages on every push to
`main`.

To switch it on once: **Settings → Pages → Source: GitHub Actions**. The site
then appears at `https://<user>.github.io/<repo>/`.

Two things make this work without further configuration:

- `base: "./"` in `vite.config.ts`, so assets resolve relative to the page. The
  usual failure mode for project pages is absolute `/assets/...` paths, which
  404 under a subpath.
- GitHub Pages serves JSON gzipped. The previous 2.7 MB Germany dataset went over
  the wire at 0.57 MB (`content-encoding: gzip`).

Pages limits are 1 GB per site and 100 GB of traffic per month; check the
Europe-wide file size and traffic against those limits. The deploy workflow runs
`npm run check` first, so a failing test blocks publication.

Updating the map data is separate: run `npm run data` locally and commit
`public/boardwalks.json`. The deployment workflow does not rebuild the data.

## Still missing for a public site

The dataset removed the old problem of hitting public Overpass instances on
every search; one query per manual rebuild is well within their usage policy.
The tile server problem is solved; one thing remains:

- Impressum and Datenschutzerklärung pages. Deliberately not built, which is why
  the tile provider is the EU one — see below.

## Base map tiles

Tiles come from [Stadia Maps](https://stadiamaps.com/) (`TILE_URL` in
`src/config.ts`), and **not** from `tile.openstreetmap.org` as they did before.

That was not a capacity decision. The OSM tile usage policy requires a clear,
unique `User-Agent` naming the app, and a browser cannot set that header from
JavaScript — so no web app complies with it at all, whatever its traffic. Their
enforcement is by `Referer`, and this site is public.

Stadia authenticates by **domain** rather than by key: the request's `Origin` and
`Referer` are matched against a domain registered in their dashboard, so no API
key ships in this bundle and there is no secret to leak or rotate. The trade-off
is a deployment prerequisite — **`xaaris.github.io` must be on the allowlist in
the Stadia dashboard, or every tile returns 401 and the map is blank.** Their
dashboard splits that into a subdomain and a domain: `xaaris` and `github.io`.

A shared host like `github.io` does work, which their documentation does not say
either way — it warns that some configurations report the host's subdomain rather
than your domain. Measured after registering, same tile, same URL:

| request                     | before |   after |
| --------------------------- | -----: | ------: |
| `Referer: xaaris.github.io` |    401 | **200** |
| no `Referer`                |    401 |     401 |

So the allowlist is genuinely enforced rather than open, and a registered domain is
all this needs. `localhost` is exempt, so local development works unconfigured.

The endpoint is `tiles-eu.stadiamaps.com` rather than the default. It is free-plan
compatible, served from Frankfurt and Paris, and otherwise the same service. A
German-language site that sends its visitors' IP addresses to a server outside the
EU is in a worse position without a Datenschutzerklärung, and using the EU
endpoint is cheaper than writing one.

The style is `alidade_smooth`, a muted basemap, because this app draws its own
brown lines on top and a busy colourful base competes with them.

**Free-tier limits.** 200,000 credits a month, and the plan hard-limits with HTTP
429 once they are gone rather than billing overage. Retina screens cost more, since
`{r}` resolves to `@2x` on them: measured on the same tile, 13 KB plain against
31 KB at `@2x`, billed at a higher rate per tile. A month of high-DPI traffic
therefore runs the allowance down faster than the view count suggests. One desktop
view at zoom 13 fetches about 20 tiles, so the ceiling is roughly ten thousand
views — ample here, but it is the number that would move first if the site got
popular.

A quota exhaustion or an outage leaves the base map blank but the boardwalks still
drawn, since the dataset is local. `map.ts` catches `tileerror` and says so once —
"Basiskarte nicht verfügbar, Wege werden weiter angezeigt" — rather than letting
the app look broken. Verified by serving 429 and 503: the hint appears and all 172
lines still draw.

An **unregistered domain is the exception**, and it is worth knowing before
deploying. Stadia answers a 401 with a valid PNG reading "401 Error — Invalid
Authentication", so the browser decodes it as a good image and `tileerror` never
fires. Cross-origin images also report `responseStatus` 0 in Resource Timing, so
the page cannot read the status without re-fetching a tile purely to inspect it.
Left undetected deliberately: the failure is permanent rather than intermittent,
identical on every tile, and already spells itself out on screen. The map will read
"401 Error" in a grid instead of showing a hint — that means the domain is not on
the allowlist.

Switching providers is one file: `TILE_URL` and `TILE_ATTRIBUTION` in
`src/config.ts`. Attribution has to keep crediting whoever serves the tiles _and_
OpenStreetMap for the underlying data; the two are separate obligations and the
footer's ODbL note covers only the latter.

`maxZoom` in `src/map.ts` is 19 while Alidade Smooth reaches 20, and that is a
choice rather than an oversight. Both work — driven to each level in a real browser,
every level from 8 to 20 returned 200 for every tile, 20 included. But z20 puts the
scale bar at 5 m: one footpath across the screen, no boardwalk in view, and four
tiles fetched for the area z19 covered in one. Nothing in the app zooms past 16 by
itself — `fitTo` caps at 16 and `Mein Standort` lands at 13 — so 19 is already two
levels of headroom for manual zooming.

## Data

Map data from [OpenStreetMap](https://www.openstreetmap.org/copyright),
available under the Open Database License (ODbL).

// Command build-dataset creates the static dataset from one Europe-wide OSM
// extract. Pass -from to use a local PBF instead of downloading it.
package main

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// Tag/value pairs that on their own mark a way as a boardwalk.
//
// kindOf() in src/boardwalks.ts classifies the same tags into the labels the UI
// shows, so a new pair usually wants a case there too.
var boardwalkTags = []struct{ Key, Value string }{
	{"surface", "wood"},
	{"bridge", "boardwalk"},
	{"boardwalk", "yes"},
	{"footway", "boardwalk"},
	{"surface", "boardwalk"},
}

// Lower-case fragments that hint at a boardwalk, covering plurals and compounds
// in names. Name-only detection is incomplete for other languages.
//
// The rule for adding a word: it must name the **structure**, not the setting.
// Bohle, Bretter, Planke, Knüppel and Steg all describe planks, logs or a raised
// walkway. Words that only say where the path goes, or what was carried along it,
// are not evidence and were measured to be mostly noise:
//
//	Holzweg   973 ways, 72 walkable and untagged — a timber haul road, and the
//	          idiom for being on the wrong track. Almost none are planked.
//	Moorweg   884 ways, 51 — a path through a moor need not be planked at all.
//	Moorpfad    7 ways,  2 — same reasoning as Moorweg.
//	Stegweg    19 ways,  4 — a way *to* a Steg is not itself one.
//
// Knüppelweg by contrast is a corduroy road by definition: 21 of the ways already
// in the file are called that, and 8 more qualify on the name alone.
var nameFragments = []string{
	"bohlenweg", "bohlensteg", "bohlenpfad", "holzsteg", "moorsteg",
	"bretterweg", "knüppeldamm", "knüppelweg", "knüppelpfad", "plankenweg",
	"boardwalk",
}

// Surfaces that rule out wooden planks.
//
// Only consulted for ways that qualify on their *name* alone. "Bohlenweg" is an
// ordinary German street name, so an asphalt track called Bohlenweg is an address,
// not a boardwalk: 39 of the 50 name-only ways in Germany are this case.
//
// A way with real evidence (bridge=boardwalk, surface=wood, ...) is never judged
// by this list. `surface=compacted` next to `bridge=boardwalk` is odd tagging, but
// the explicit tag is the stronger signal.
var nonWoodSurfaces = []string{
	"asphalt", "concrete", "concrete:lanes", "concrete:plates",
	"paving_stones", "sett", "cobblestone", "unhewn_cobblestone",
	"compacted", "gravel", "fine_gravel", "pebblestone",
	"dirt", "ground", "earth", "mud", "sand", "grass", "grass_paver",
	"metal", "clay", "rock", "stone", "unpaved", "paved",
}

// highway values that can plausibly be walked on.
var relevantHighways = []string{
	"footway", "path", "cycleway", "bridleway", "pedestrian", "steps", "track",
}

// Tags the UI needs: exactly what kindOf() reads (titleOf() uses the name, which
// ships separately). Grouping reads none of them, so this list is purely about
// display. Cards no longer show raw tags, so surface/boardwalk/footway were
// dropped; they are still read by the filter above, just not shipped.
var keepTags = []string{
	"highway", "man_made", "bridge",
}

const (
	userAgent = "Bohlenwegweiser-dataset-builder/0.1 (hobby project)"

	// Paths shorter than this are dropped: a 20 m plank across a ditch is not
	// something anyone travels to see, and leaving them out halves the file to
	// 0.54 MB gzipped. Must match MIN_LENGTH_M in src/config.ts.
	minLengthM = 25.0
)

// --- Output format ---
//
// Keys are short because they repeat tens of thousands of times. The matching
// reader is loadDataset() in src/dataset.ts.

type dataset struct {
	// When the data was generated, so the UI can show its age.
	Generated string `json:"generated"`
	// Timestamp of the underlying OSM snapshot.
	OSMBase string `json:"osmBase,omitzero"`
	// minLat, minLon, maxLat, maxLon of the covered region.
	BBox [4]float64 `json:"bbox"`
	Ways []outWay   `json:"ways"`
}

type outWay struct {
	I int64             `json:"i"`          // OSM way id
	N string            `json:"n,omitzero"` // name
	T map[string]string `json:"t,omitzero"` // the kept tags
	G [][2]float64      `json:"g"`          // geometry as [lat, lon] pairs
	// Group id: the smallest way id in this way's group. Omitted when it equals
	// I, so the field only appears on ways that join a lower-numbered one. The
	// browser groups by this instead of recomputing the components.
	C int64 `json:"c,omitzero"`
}

func main() {
	log.SetFlags(0)

	out := flag.String("out", filepath.Join("public", "boardwalks.json"),
		"where to write the dataset")
	from := flag.String("from", europeExtract, "local PBF file or HTTPS extract URL")
	region := flag.String("region", "", "region label for progress messages")
	flag.Parse()
	if *region != "" {
		log.SetPrefix("[" + *region + "] ")
		log.Print("starting extract")
	}

	if err := run(*out, *from); err != nil {
		log.Fatal(err)
	}
}

func run(out, from string) error {
	// Ctrl-C cancels the download instead of leaving it running.
	ctx, stop := context.WithCancel(context.Background())
	defer stop()

	ways, bbox, timestamp, err := readPBF(ctx, from)
	if err != nil {
		return fmt.Errorf("reading extract: %w", err)
	}
	if timestamp.IsZero() {
		return fmt.Errorf("PBF has no replication timestamp")
	}
	if len(ways) == 0 {
		return fmt.Errorf("no ways left after filtering: the tag filters are probably wrong")
	}

	// Drop paths shorter than the UI's minimum. This has to run on assembled
	// groups, not single ways: 81% of ways are under 25 m because OSM splits
	// paths into short segments, so filtering them individually would delete 725
	// boardwalks that are long enough once joined.
	beforeLength := len(ways)
	ways, groupCount := groupAndFilter(ways, minLengthM)
	if len(ways) == 0 {
		return fmt.Errorf("no ways left after the length filter")
	}

	// Sorting by id keeps the way order stable between refreshes.
	slices.SortFunc(ways, func(a, b outWay) int { return cmp.Compare(a.I, b.I) })

	size, err := writeJSON(out, dataset{
		Generated: time.Now().UTC().Format(time.RFC3339),
		OSMBase:   timestamp.UTC().Format(time.RFC3339),
		BBox:      bbox,
		Ways:      ways,
	})
	if err != nil {
		return fmt.Errorf("writing %s: %w", out, err)
	}

	log.Printf("candidate ways:        %d", beforeLength)
	log.Printf("  dropped, group < %.0fm: %d", minLengthM, beforeLength-len(ways))
	log.Printf("ways written:           %d", len(ways))
	log.Printf("groups:                 %d", groupCount)
	log.Printf("%s: %.2f MB (roughly a fifth of that gzipped)",
		out, float64(size)/(1<<20))

	return nil
}

func isRelevant(tags map[string]string) bool {
	return slices.Contains(relevantHighways, tags["highway"]) ||
		tags["man_made"] == "pier"
}

// looksLikeBoardwalk reports whether the tags say anything about a boardwalk at
// all. That is the whole test for shipping a way; the browser only grades the
// evidence into a label afterwards.
func looksLikeBoardwalk(tags map[string]string) bool {
	for _, t := range boardwalkTags {
		if tags[t.Key] == t.Value {
			return true
		}
	}

	// No telling tag, so the name is the only evidence — and a name is weak
	// evidence, because "Bohlenweg" is an ordinary German street name. A stated
	// surface that cannot be planks outweighs it.
	return matchesName(tags["name"]) && !hasNonWoodSurface(tags["surface"])
}

func matchesName(name string) bool {
	lower := strings.ToLower(name)
	return lower != "" && slices.ContainsFunc(nameFragments, func(f string) bool {
		return strings.Contains(lower, f)
	})
}

// hasNonWoodSurface reports whether the surface value rules out wooden planks.
//
// Any mention of wood wins, so `wood;gravel` and `woodchips` are kept. That is
// deliberately generous: woodchips are not planks, but a path named Knüppeldamm
// laid with woodchips is a genuine soft-ground path rather than a street address,
// which is what this check is for.
//
// An absent surface tag is not contrary evidence either, so those 11 ways stay.
func hasNonWoodSurface(surface string) bool {
	lower := strings.ToLower(strings.TrimSpace(surface))
	if lower == "" || strings.Contains(lower, "wood") {
		return false
	}
	return slices.Contains(nonWoodSurfaces, lower)
}

// pickTags keeps only the tags the UI reads. Returns nil rather than an empty
// map, because `omitzero` drops a nil map but writes `{}` for an empty one.
func pickTags(tags map[string]string) map[string]string {
	out := maps.Collect(func(yield func(string, string) bool) {
		for _, k := range keepTags {
			if v := tags[k]; v != "" && !yield(k, v) {
				return
			}
		}
	})
	if len(out) == 0 {
		return nil
	}
	return out
}

func round5(v float64) float64 {
	return math.Round(v*1e5) / 1e5
}

// writeJSON writes atomically, so an interrupted run cannot leave the app with a
// half-written dataset. Returns the number of bytes written.
func writeJSON(path string, data dataset) (int, error) {
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return 0, err
		}
	}

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(data); err != nil {
		return 0, err
	}

	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, buf.Bytes(), 0o644); err != nil {
		return 0, err
	}
	if err := os.Rename(tmp, path); err != nil {
		return 0, err
	}
	return buf.Len(), nil
}

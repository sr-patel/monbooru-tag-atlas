package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"strings"
	"testing"
)

func testSnapshot() *TagNetworkSnapshot {
	return &TagNetworkSnapshot{
		TotalPhotos: 100,
		TagCounts: map[string]int{
			"beach": 30, "ocean": 28, "sand": 24, "city": 25,
			"street": 23, "building": 20, "rare": 2,
		},
		RawEdges: []TagCoOccurrence{
			{Source: "beach", Target: "ocean", Weight: 20},
			{Source: "beach", Target: "sand", Weight: 18},
			{Source: "ocean", Target: "sand", Weight: 16},
			{Source: "building", Target: "city", Weight: 17},
			{Source: "building", Target: "street", Weight: 14},
			{Source: "city", Target: "street", Weight: 18},
			{Source: "beach", Target: "city", Weight: 2},
			{Source: "ocean", Target: "rare", Weight: 1},
		},
		Categories: map[string]string{"beach": "general", "ocean": "general"},
	}
}

func stableGraphJSON(t *testing.T, graph TagNetworkGraph) string {
	t.Helper()
	graph.GeneratedAt = "<time>"
	graph.Stats.BuildMs = 0
	data, err := json.Marshal(graph)
	if err != nil {
		t.Fatalf("marshal graph: %v", err)
	}
	return string(data)
}

func testOptions() TagNetworkOptions {
	return ResolveOptions(TagNetworkOptionsPatch{
		MinTagCount:  intPtr(3),
		MaxNodes:     intPtr(20),
		MinScore:     floatPtr(0.04),
		PMIThreshold: floatPtr(-10),
	})
}

func intPtr(v int) *int           { return &v }
func floatPtr(v float64) *float64 { return &v }

func TestGraphIsStable(t *testing.T) {
	options := testOptions()
	first := BuildTagNetworkGraph(testSnapshot(), options)
	second := BuildTagNetworkGraph(testSnapshot(), options)
	if stableGraphJSON(t, first) != stableGraphJSON(t, second) {
		t.Fatal("identical data produced different graphs")
	}
	if first.Version != graphVersion {
		t.Fatalf("version = %d, want %d", first.Version, graphVersion)
	}
	if len(first.Nodes) != 6 {
		t.Fatalf("nodes = %d, want 6", len(first.Nodes))
	}
	for _, node := range first.Nodes {
		if math.IsNaN(node.X) || math.IsInf(node.X, 0) || math.IsNaN(node.Y) || math.IsInf(node.Y, 0) {
			t.Fatalf("node %s has non-finite coordinates: %v,%v", node.ID, node.X, node.Y)
		}
	}
	if len(first.Clusters) == 0 {
		t.Fatal("expected clusters")
	}
	for _, cluster := range first.Clusters {
		if cluster.Radius <= 0 || len(cluster.Hull) != hullPointCount {
			t.Fatalf("cluster %d has radius %v and %d hull points", cluster.ID, cluster.Radius, len(cluster.Hull))
		}
	}
}

func TestScoreEdgesDiscountsOneOffCoincidences(t *testing.T) {
	snapshot := testSnapshot()
	edges := ScoreEdges(snapshot.RawEdges, snapshot.TagCounts, snapshot.TotalPhotos, -10, 0)
	scores := map[string]float64{}
	for _, edge := range edges {
		scores[edge.Source+"|"+edge.Target] = edge.Score
	}
	strong, strongOK := scores["beach|ocean"]
	rare, rareOK := scores["ocean|rare"]
	if !strongOK || !rareOK {
		t.Fatalf("missing scored edges: strong=%v rare=%v", strongOK, rareOK)
	}
	if !(strong > rare) {
		t.Fatalf("strong score %v is not above rare score %v", strong, rare)
	}
}

func TestPruneMegaTags(t *testing.T) {
	pruned := PruneMegaTags(map[string]int{"always": 36, "sometimes": 35, "rare": 2}, 100, 0.35)
	if !pruned["always"] {
		t.Fatal("tag on 36% of images should be pruned at 35%")
	}
	if pruned["sometimes"] {
		t.Fatal("tag on exactly 35% is not above the threshold")
	}
	if pruned["rare"] {
		t.Fatal("rare tag must not be pruned")
	}
}

func TestSnapshotForMinWeight(t *testing.T) {
	snapshot := &TagNetworkSnapshot{
		TagCounts: map[string]int{"a": 1}, TotalPhotos: 1,
		RawEdges: []TagCoOccurrence{
			{Source: "a", Target: "b", Weight: 5},
			{Source: "a", Target: "c", Weight: 3},
			{Source: "a", Target: "d", Weight: 2},
			{Source: "a", Target: "e", Weight: 1},
		},
	}
	filtered := snapshot.snapshotFor(2)
	if len(filtered.RawEdges) != 3 {
		t.Fatalf("edges = %d, want 3", len(filtered.RawEdges))
	}
	if filtered.TagCounts["a"] != 1 || filtered.TotalPhotos != 1 {
		t.Fatal("snapshotFor must share counts and totals")
	}
	for _, edge := range filtered.RawEdges {
		if edge.Weight < 2 {
			t.Fatalf("edge %v slipped under minWeight", edge)
		}
	}
}

func TestResolveOptionsAppliesKiwiDefaultsAndBounds(t *testing.T) {
	defaults := ResolveOptions(TagNetworkOptionsPatch{})
	if defaults.MinTagCount != 10 || defaults.MinWeight != 2 || defaults.MaxNodes != 100 ||
		defaults.MegaTagPct != 0.35 || defaults.PMIThreshold != 0.5 || defaults.MinScore != 0.12 || defaults.MaxDegree != 6 {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	clamped := ResolveOptions(TagNetworkOptionsPatch{
		MinTagCount: intPtr(-5), MinWeight: intPtr(0), MaxNodes: intPtr(9999),
		MegaTagPct: floatPtr(2), PMIThreshold: floatPtr(-100), MinScore: floatPtr(3), MaxDegree: intPtr(0),
	})
	if clamped.MinTagCount != 0 || clamped.MinWeight != 1 || clamped.MaxNodes != maxAtlasNodes ||
		clamped.MegaTagPct != 1 || clamped.PMIThreshold != -50 || clamped.MinScore != 1 || clamped.MaxDegree != 1 {
		t.Fatalf("unexpected clamped options: %+v", clamped)
	}
}

func scopeSnapshot(tagCount int) *TagNetworkSnapshot {
	counts := make(map[string]int, tagCount)
	scan := make([]string, 0, tagCount)
	edges := make([]TagCoOccurrence, 0, tagCount)
	for i := 0; i < tagCount; i++ {
		name := fmt.Sprintf("tag%03d", i)
		counts[name] = 50 - i%20
		scan = append(scan, name)
	}
	for i := 0; i+1 < tagCount; i++ {
		edges = append(edges, TagCoOccurrence{Source: scan[i], Target: scan[i+1], Weight: 5 + i%10})
	}
	return &TagNetworkSnapshot{
		TagCounts: counts, TotalPhotos: 1000, RawEdges: edges,
		Categories: map[string]string{}, ScanTags: scan,
	}
}

func TestProportionalScopeScalesWithLibrary(t *testing.T) {
	base := TagNetworkOptionsPatch{
		MinTagCount: intPtr(0), MinScore: floatPtr(0), PMIThreshold: floatPtr(-10),
		MegaTagPct: floatPtr(1), MaxNodes: intPtr(maxAtlasNodes),
	}
	proportional := base
	proportional.ScopePct = floatPtr(0.1)
	proportional.ScopeMin = intPtr(2)
	small := BuildTagNetworkGraph(scopeSnapshot(40), ResolveOptions(proportional))
	large := BuildTagNetworkGraph(scopeSnapshot(100), ResolveOptions(proportional))
	if small.Stats.Tags != 4 || large.Stats.Tags != 10 {
		t.Fatalf("proportional scope: small=%d large=%d, want 4 and 10", small.Stats.Tags, large.Stats.Tags)
	}
	if small.Stats.MappableTags != 40 || large.Stats.MappableTags != 100 || large.Stats.LibraryTags != 100 {
		t.Fatalf("stats pools: small=%+v large=%+v", small.Stats, large.Stats)
	}
	flooredPatch := base
	flooredPatch.ScopePct = floatPtr(0.1)
	flooredPatch.ScopeMin = intPtr(12)
	floored := BuildTagNetworkGraph(scopeSnapshot(40), ResolveOptions(flooredPatch))
	if floored.Stats.Tags != 12 {
		t.Fatalf("scope floor: got %d nodes, want 12", floored.Stats.Tags)
	}
	fixedPatch := base
	fixedPatch.MaxNodes = intPtr(5)
	fixedA := BuildTagNetworkGraph(scopeSnapshot(40), ResolveOptions(fixedPatch))
	fixedB := BuildTagNetworkGraph(scopeSnapshot(100), ResolveOptions(fixedPatch))
	if fixedA.Stats.Tags != 5 || fixedB.Stats.Tags != 5 {
		t.Fatalf("fixed maxNodes should stay fixed: %d, %d", fixedA.Stats.Tags, fixedB.Stats.Tags)
	}
	clamped := ResolveOptions(TagNetworkOptionsPatch{ScopePct: floatPtr(4), ScopeMin: intPtr(9999)})
	if clamped.ScopePct != 1 || clamped.ScopeMin != maxAtlasNodes {
		t.Fatalf("scope options not clamped: %g %d", clamped.ScopePct, clamped.ScopeMin)
	}
}

func TestScopeFloorIsCappedByShareOfPool(t *testing.T) {
	base := TagNetworkOptionsPatch{
		MinTagCount: intPtr(0), MinScore: floatPtr(0), PMIThreshold: floatPtr(-10),
		MegaTagPct: floatPtr(1), MaxNodes: intPtr(maxAtlasNodes),
	}
	// The numbers the page sends for its presets on a 40-tag pool: the floors
	// are capped so every size stays a distinct share of the pool.
	presets := []struct {
		name        string
		pct         float64
		floor       int
		floorCap    float64
		wantOnForty int
	}{
		{"Core", 0.05, 10, 0.25, 10},
		{"Balanced", 0.12, 20, 0.5, 20},
		{"Detailed", 0.25, 30, 0.65, 26},
		{"Broad", 0.5, 40, 0.85, 34},
		{"Everything", 1, 0, 0, 40},
	}
	for _, preset := range presets {
		patch := base
		patch.ScopePct = floatPtr(preset.pct)
		patch.ScopeMin = intPtr(preset.floor)
		patch.ScopeMinPct = floatPtr(preset.floorCap)
		graph := BuildTagNetworkGraph(scopeSnapshot(40), ResolveOptions(patch))
		if graph.Stats.Tags != preset.wantOnForty {
			t.Errorf("%s on 40 tags: got %d nodes, want %d", preset.name, graph.Stats.Tags, preset.wantOnForty)
		}
	}
	// On a small pool the floor shrinks with the pool instead of taking it all.
	tiny := base
	tiny.ScopePct = floatPtr(0.05)
	tiny.ScopeMin = intPtr(10)
	tiny.ScopeMinPct = floatPtr(0.25)
	if graph := BuildTagNetworkGraph(scopeSnapshot(20), ResolveOptions(tiny)); graph.Stats.Tags != 5 {
		t.Errorf("Core floor on 20 tags: got %d nodes, want 5", graph.Stats.Tags)
	}
	// Once the share passes the floor the presets grow with the library again.
	large := base
	large.ScopePct = floatPtr(0.5)
	large.ScopeMin = intPtr(40)
	large.ScopeMinPct = floatPtr(0.85)
	if graph := BuildTagNetworkGraph(scopeSnapshot(500), ResolveOptions(large)); graph.Stats.Tags != 250 {
		t.Errorf("Broad on 500 tags: got %d nodes, want 250", graph.Stats.Tags)
	}
	// A share preset never takes the whole pool, even on a tiny library.
	swallow := base
	swallow.ScopePct = floatPtr(0.5)
	swallow.ScopeMin = intPtr(40)
	swallow.ScopeMinPct = floatPtr(0.85)
	if graph := BuildTagNetworkGraph(scopeSnapshot(4), ResolveOptions(swallow)); graph.Stats.Tags != 3 {
		t.Errorf("Broad on 4 tags: got %d nodes, want 3", graph.Stats.Tags)
	}
	clamped := ResolveOptions(TagNetworkOptionsPatch{ScopeMinPct: floatPtr(3)})
	if clamped.ScopeMinPct != 1 {
		t.Errorf("scopeMinPct not clamped: %g", clamped.ScopeMinPct)
	}
}

func TestTagSearchTerm(t *testing.T) {
	cases := []struct {
		category, name, want string
	}{
		{"general", "beach", "beach"},
		{"", "beach", "beach"},
		{"character", "hatsune_miku", "character:hatsune_miku"},
		{"general", "blue sky", "\"blue sky\""},
		{"artist", "some one", "artist:\"some one\""},
	}
	for _, tc := range cases {
		if got := tagSearchTerm(tc.category, tc.name); got != tc.want {
			t.Errorf("tagSearchTerm(%q, %q) = %q, want %q", tc.category, tc.name, got, tc.want)
		}
	}
}

func TestGraphCacheKeyDistinguishesPresets(t *testing.T) {
	base := ResolveOptions(TagNetworkOptionsPatch{})
	same := ResolveOptions(TagNetworkOptionsPatch{})
	if graphCacheKey(base) != graphCacheKey(same) {
		t.Fatal("identical options should share a cache key")
	}
	other := base
	other.MinScore = 0.22
	other.MaxDegree = 4
	if graphCacheKey(base) == graphCacheKey(other) {
		t.Fatal("different presets must not share a cache key")
	}
	categories := []string{"artist"}
	withArtist := ResolveOptions(TagNetworkOptionsPatch{Categories: &categories})
	if graphCacheKey(withArtist) == graphCacheKey(base) {
		t.Fatal("different category filters must not share a cache key")
	}
	capped := ResolveOptions(TagNetworkOptionsPatch{ScopePct: floatPtr(0.5), ScopeMin: intPtr(40), ScopeMinPct: floatPtr(0.85)})
	uncapped := ResolveOptions(TagNetworkOptionsPatch{ScopePct: floatPtr(0.5), ScopeMin: intPtr(40)})
	if graphCacheKey(capped) == graphCacheKey(uncapped) {
		t.Fatal("a capped scope floor must not share a cache key with an uncapped one")
	}
}

func categorySnapshot() *TagNetworkSnapshot {
	return &TagNetworkSnapshot{
		TotalPhotos: 100,
		TagCounts: map[string]int{
			"beach": 30, "ocean": 28, "kaze": 22, "mio": 21, "sensitive": 18, "miku": 17,
		},
		RawEdges: []TagCoOccurrence{
			{Source: "beach", Target: "ocean", Weight: 20},
			{Source: "kaze", Target: "mio", Weight: 16},
			{Source: "beach", Target: "miku", Weight: 12},
		},
		Categories: map[string]string{
			"beach": "general", "ocean": "general",
			"kaze": "artist", "mio": "artist",
			"sensitive": "rating", "miku": "character",
		},
		CategoryOptions: []TagCategory{
			{Name: "artist", Color: "#cc0000", Tags: 2},
			{Name: "character", Color: "#00aa00", Tags: 1},
			{Name: "general", Color: "#3d90e3", Tags: 2},
			{Name: "rating", Color: "#996666", Tags: 1},
		},
	}
}

func categoryTestPatch() TagNetworkOptionsPatch {
	return TagNetworkOptionsPatch{
		MinTagCount:  intPtr(3),
		MaxNodes:     intPtr(20),
		MinScore:     floatPtr(0.04),
		PMIThreshold: floatPtr(-10),
	}
}

func graphNodeIDs(graph TagNetworkGraph) map[string]bool {
	ids := make(map[string]bool, len(graph.Nodes))
	for _, node := range graph.Nodes {
		ids[node.ID] = true
	}
	return ids
}

func TestDefaultCategoriesShowGeneralCopyrightAndCharacter(t *testing.T) {
	defaults := ResolveOptions(TagNetworkOptionsPatch{})
	if strings.Join(defaults.Categories, ",") != "character,copyright,general" {
		t.Fatalf("default categories = %v, want character,copyright,general", defaults.Categories)
	}

	graph := BuildTagNetworkGraph(categorySnapshot(), ResolveOptions(categoryTestPatch()))
	ids := graphNodeIDs(graph)
	if len(ids) != 3 || !ids["beach"] || !ids["ocean"] || !ids["miku"] {
		t.Fatalf("default category filter nodes = %v, want beach, ocean, miku", ids)
	}
	if graph.Stats.MappableTags != 3 || graph.Stats.LibraryTags != 6 {
		t.Fatalf("default category stats = %+v, want 3 mappable of 6 library tags", graph.Stats)
	}
	if graph.Stats.Links != 2 {
		t.Fatalf("default category links = %d, want 2 (beach-ocean, beach-miku)", graph.Stats.Links)
	}
	if len(graph.CategoryOptions) != 4 || graph.CategoryOptions[0].Name != "artist" || graph.CategoryOptions[0].Tags != 2 {
		t.Fatalf("category options were not carried into the graph: %+v", graph.CategoryOptions)
	}
}

func TestCategoryFilterCanSelectOthersAndHideAll(t *testing.T) {
	patch := categoryTestPatch()

	artistOnly := []string{"artist"}
	patch.Categories = &artistOnly
	graph := BuildTagNetworkGraph(categorySnapshot(), ResolveOptions(patch))
	ids := graphNodeIDs(graph)
	if len(ids) != 2 || !ids["kaze"] || !ids["mio"] {
		t.Fatalf("artist filter nodes = %v, want kaze and mio", ids)
	}
	if graph.Stats.MappableTags != 2 || graph.Stats.Links != 1 {
		t.Fatalf("artist filter stats = %+v, want 2 mappable tags and 1 link", graph.Stats)
	}

	none := []string{}
	patch.Categories = &none
	graph = BuildTagNetworkGraph(categorySnapshot(), ResolveOptions(patch))
	if len(graph.Nodes) != 0 || graph.Nodes == nil {
		t.Fatalf("empty category filter nodes = %v, want empty non-nil slice", graph.Nodes)
	}
	if graph.Stats.MappableTags != 0 {
		t.Fatalf("empty category filter mappable tags = %d, want 0", graph.Stats.MappableTags)
	}
	if len(graph.CategoryOptions) != 4 {
		t.Fatalf("empty graph lost its category options: %+v", graph.CategoryOptions)
	}
	data, err := json.Marshal(graph)
	if err != nil {
		t.Fatalf("marshal empty graph: %v", err)
	}
	if !strings.Contains(string(data), `"categoryOptions":[`) {
		t.Fatalf("empty graph JSON should carry categoryOptions as an array: %s", data)
	}
}

func TestUnknownCategoryCountsAsGeneral(t *testing.T) {
	snapshot := &TagNetworkSnapshot{
		TotalPhotos: 100,
		TagCounts:   map[string]int{"a": 20, "b": 19},
		RawEdges:    []TagCoOccurrence{{Source: "a", Target: "b", Weight: 10}},
		Categories:  map[string]string{},
	}
	graph := BuildTagNetworkGraph(snapshot, ResolveOptions(categoryTestPatch()))
	ids := graphNodeIDs(graph)
	if len(ids) != 2 || !ids["a"] || !ids["b"] {
		t.Fatalf("tags without category metadata should show under general: %v", ids)
	}
}

func TestResolveOptionsNormalisesCategories(t *testing.T) {
	list := []string{" General ", "artist", "ARTIST", ""}
	options := ResolveOptions(TagNetworkOptionsPatch{Categories: &list})
	if strings.Join(options.Categories, ",") != "artist,general" {
		t.Fatalf("normalised categories = %v, want artist,general", options.Categories)
	}
	empty := []string{}
	options = ResolveOptions(TagNetworkOptionsPatch{Categories: &empty})
	if options.Categories == nil || len(options.Categories) != 0 {
		t.Fatalf("explicit empty categories must stay empty, got %#v", options.Categories)
	}
}

func TestParseGraphOptionsCategories(t *testing.T) {
	defaults, err := parseGraphOptions(url.Values{})
	if err != nil {
		t.Fatalf("default options: %v", err)
	}
	if strings.Join(defaults.Categories, ",") != "character,copyright,general" {
		t.Fatalf("absent categories = %v, want the default three", defaults.Categories)
	}

	explicit, err := parseGraphOptions(url.Values{"categories": {" Artist , general "}})
	if err != nil {
		t.Fatalf("explicit categories: %v", err)
	}
	if strings.Join(explicit.Categories, ",") != "artist,general" {
		t.Fatalf("explicit categories = %v, want artist,general", explicit.Categories)
	}

	repeated, err := parseGraphOptions(url.Values{"categories": {"artist", "rating,general"}})
	if err != nil {
		t.Fatalf("repeated categories: %v", err)
	}
	if strings.Join(repeated.Categories, ",") != "artist,general,rating" {
		t.Fatalf("repeated categories = %v, want artist,general,rating", repeated.Categories)
	}

	none, err := parseGraphOptions(url.Values{"categories": {""}})
	if err != nil {
		t.Fatalf("empty categories: %v", err)
	}
	if none.Categories == nil || len(none.Categories) != 0 {
		t.Fatalf("categories= should select nothing, got %#v", none.Categories)
	}
}

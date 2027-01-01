package main

import (
	"encoding/json"
	"fmt"
	"math"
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
}

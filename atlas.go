package main

// This file is a Go port of Kiwi's deterministic tag co-occurrence graph
// model (server/src/tag-network.mts). See README.md for attribution.

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

const (
	graphVersion         = 2
	maxGraphCacheEntries = 12
	maxCandidateEdges    = 50000
	maxAtlasNodes        = 650
	defaultMinTagCount   = 10
	defaultMinWeight     = 2
	defaultMaxNodes      = 100
	defaultMegaTagPct    = 0.35
	defaultPMIThreshold  = 0.5
	defaultMinScore      = 0.12
	defaultMaxDegree     = 6
	// Monbooru's default category filter: only these categories' tags are drawn
	// unless the page asks for others. Kept sorted for stable cache keys.
	defaultCategoryGeneral   = "general"
	defaultCategoryCopyright = "copyright"
	defaultCategoryCharacter = "character"
	defaultUnknownCategory   = defaultCategoryGeneral
	communityCount           = 12
	communityResolution      = 1.08
	hullPointCount           = 28
	clusterAttemptLimit      = 2000
	memberBaseRadius         = 72
	memberBaseDistance       = 38
	memberDistanceGrowth     = 42
	memberHullPadding        = 46
	clusterPlacementStep     = 72
	clusterOverlapMargin     = 96
)

var goldenAngle = math.Pi * (3 - math.Sqrt(5))

var communityColors = [communityCount]string{
	"#8b5cf6",
	"#10b981",
	"#3b82f6",
	"#f97316",
	"#ec4899",
	"#06b6d4",
	"#eab308",
	"#6366f1",
	"#ef4444",
	"#14b8a6",
	"#84cc16",
	"#f43f5e",
}

// defaultCategories is the set of Monbooru tag categories shown by default.
var defaultCategories = []string{
	defaultCategoryCharacter,
	defaultCategoryCopyright,
	defaultCategoryGeneral,
}

// TagCategory is one Monbooru tag category offered by the page's category
// filter. Tags counts the library tags in that category, whatever is filtered.
type TagCategory struct {
	Name  string `json:"name"`
	Color string `json:"color"`
	Tags  int    `json:"tags"`
}

// TagCoOccurrence is one raw co-occurrence pair from the library snapshot.
type TagCoOccurrence struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Weight int    `json:"weight"`
}

// TagNetworkSnapshot is the per-gallery source data every graph preset shares.
type TagNetworkSnapshot struct {
	TagCounts   map[string]int
	TotalPhotos int
	RawEdges    []TagCoOccurrence
	Categories  map[string]string
	// CategoryOptions lists the gallery's tag categories for the filter UI.
	CategoryOptions []TagCategory
	// ScanTags are the most-used tag names whose co-occurrences were collected
	// (at most maxAtlasNodes). Proportional scopes are measured against the
	// non-mega part of this pool so the pool never exceeds what can be mapped.
	ScanTags []string
}

// TagNetworkOptions are the resolved options of one graph build.
type TagNetworkOptions struct {
	MinTagCount int
	MinWeight   int
	MaxNodes    int
	// ScopePct, when above zero, scales the node cap with the library: the cap
	// becomes ScopePct of the mappable tags, raised to ScopeMin and limited by
	// MaxNodes. Zero keeps Kiwi's fixed MaxNodes behaviour.
	ScopePct float64
	ScopeMin int
	// ScopeMinPct, when above zero, caps ScopeMin at that share of the mappable
	// tags so a floor never takes a small library's whole pool.
	ScopeMinPct  float64
	MegaTagPct   float64
	PMIThreshold float64
	MinScore     float64
	MaxDegree    int
	// Categories restricts the graph to tags in these tag categories. An empty
	// (non-nil) slice hides every tag; nil means the built-in defaults.
	Categories []string
}

// TagNetworkOptionsPatch has zero values meaning "use the default", except for
// fields whose zero is meaningful, which are carried as pointers.
type TagNetworkOptionsPatch struct {
	MinTagCount  *int
	MinWeight    *int
	MaxNodes     *int
	ScopePct     *float64
	ScopeMin     *int
	ScopeMinPct  *float64
	MegaTagPct   *float64
	PMIThreshold *float64
	MinScore     *float64
	MaxDegree    *int
	// Categories is nil when the request did not name categories (defaults
	// apply) and a pointer to a possibly empty list when it did.
	Categories *[]string
}

// ScoredEdge is a scored and (after topKSparsify) kept co-occurrence link.
type ScoredEdge struct {
	Source  string  `json:"source"`
	Target  string  `json:"target"`
	Weight  int     `json:"weight"`
	PMI     float64 `json:"pmi"`
	NPMI    float64 `json:"npmi"`
	Overlap float64 `json:"overlap"`
	Score   float64 `json:"score"`
}

// TagNetworkNode is one tag on the atlas.
type TagNetworkNode struct {
	ID        string  `json:"id"`
	Count     int     `json:"count"`
	Community int     `json:"community"`
	Color     string  `json:"color"`
	Val       float64 `json:"val"`
	Degree    int     `json:"degree"`
	Strength  float64 `json:"strength"`
	Rank      int     `json:"rank"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	FX        float64 `json:"fx"`
	FY        float64 `json:"fy"`
}

// AtlasPoint is one point of a cluster hull.
type AtlasPoint struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// TagNetworkCluster is one detected community with its placed hull.
type TagNetworkCluster struct {
	ID         int          `json:"id"`
	Color      string       `json:"color"`
	Hull       []AtlasPoint `json:"hull"`
	NodeCount  int          `json:"nodeCount"`
	Label      string       `json:"label"`
	LabelCount int          `json:"labelCount"`
	TotalItems int          `json:"totalItems"`
	Radius     float64      `json:"radius"`
	CX         float64      `json:"cx"`
	CY         float64      `json:"cy"`
}

// TagNetworkStats summarises one build.
type TagNetworkStats struct {
	Tags           int   `json:"tags"`
	Links          int   `json:"links"`
	InterLinks     int   `json:"interLinks"`
	Communities    int   `json:"communities"`
	PrunedMegaTags int   `json:"prunedMegaTags"`
	CandidateLinks int   `json:"candidateLinks"`
	LibraryTags    int   `json:"libraryTags"`
	MappableTags   int   `json:"mappableTags"`
	BuildMs        int64 `json:"buildMs"`
}

// TagNetworkGraph is the payload the page draws. Categories is an addition for
// Monbooru: it lets the page turn a graph tag into the right search term.
type TagNetworkGraph struct {
	Version         int                 `json:"version"`
	GeneratedAt     string              `json:"generatedAt"`
	Nodes           []TagNetworkNode    `json:"nodes"`
	Links           []ScoredEdge        `json:"links"`
	InterLinks      []ScoredEdge        `json:"interLinks"`
	Clusters        []TagNetworkCluster `json:"clusters"`
	Stats           TagNetworkStats     `json:"stats"`
	Categories      map[string]string   `json:"categories"`
	CategoryOptions []TagCategory       `json:"categoryOptions"`
}

// compareText mirrors Kiwi's localeCompare(..., {sensitivity: 'base'}) for the
// tag names this graph uses, with the original spelling as a tie-break.
func compareText(a, b string) int {
	al, bl := strings.ToLower(a), strings.ToLower(b)
	if al != bl {
		return strings.Compare(al, bl)
	}
	return strings.Compare(a, b)
}

func getCommunityColor(community int) string {
	index := community % len(communityColors)
	if index < 0 {
		index += len(communityColors)
	}
	return communityColors[index]
}

func clampFloat(value, minimum, maximum float64) float64 {
	return math.Min(maximum, math.Max(minimum, value))
}

// PruneMegaTags returns tags that appear on more than megaTagPct of all images.
func PruneMegaTags(tagCounts map[string]int, totalPhotos int, megaTagPct float64) map[string]bool {
	pruned := make(map[string]bool)
	for tag, count := range tagCounts {
		if totalPhotos > 0 && float64(count)/float64(totalPhotos) > megaTagPct {
			pruned[tag] = true
		}
	}
	return pruned
}

// ScoreEdges discounts low-support coincidences instead of clustering by raw
// PMI alone.
func ScoreEdges(rawEdges []TagCoOccurrence, tagCounts map[string]int, totalPhotos int, pmiThreshold, minScore float64) []ScoredEdge {
	if totalPhotos <= 0 {
		return []ScoredEdge{}
	}
	edges := make([]ScoredEdge, 0, len(rawEdges))
	total := float64(totalPhotos)
	for _, rawEdge := range rawEdges {
		weight := rawEdge.Weight
		countA := tagCounts[rawEdge.Source]
		countB := tagCounts[rawEdge.Target]
		if weight <= 0 || countA <= 0 || countB <= 0 {
			continue
		}
		pa := float64(countA) / total
		pb := float64(countB) / total
		pab := float64(weight) / total
		pmi := math.Log2(pab / (pa * pb))
		if math.IsNaN(pmi) || math.IsInf(pmi, 0) || pmi < pmiThreshold {
			continue
		}
		information := -math.Log2(pab)
		npmi := 1.0
		if information > 0 {
			npmi = clampFloat(pmi/information, -1, 1)
		}
		cosine := clampFloat(float64(weight)/math.Sqrt(float64(countA)*float64(countB)), 0, 1)
		overlap := clampFloat(float64(weight)/float64(min(countA, countB)), 0, 1)
		supportReliability := 1 - math.Exp(-float64(weight)/3)
		score := supportReliability * (0.5*math.Max(npmi, 0) + 0.3*cosine + 0.2*overlap)
		if score >= minScore {
			edges = append(edges, ScoredEdge{
				Source:  rawEdge.Source,
				Target:  rawEdge.Target,
				Weight:  weight,
				PMI:     pmi,
				NPMI:    npmi,
				Overlap: overlap,
				Score:   score,
			})
		}
	}
	sort.SliceStable(edges, func(i, j int) bool {
		a, b := edges[i], edges[j]
		if a.Score != b.Score {
			return a.Score > b.Score
		}
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		if c := compareText(a.Source, b.Source); c != 0 {
			return c < 0
		}
		return compareText(a.Target, b.Target) < 0
	})
	return edges
}

func edgeKey(edge ScoredEdge) string {
	if edge.Source < edge.Target {
		return edge.Source + "\x00" + edge.Target
	}
	return edge.Target + "\x00" + edge.Source
}

// TopKSparsify keeps an edge when it is among the strongest maxDegree edges of
// at least one endpoint.
func TopKSparsify(edges []ScoredEdge, maxDegree int) []ScoredEdge {
	byNode := make(map[string][]ScoredEdge)
	for _, edge := range edges {
		byNode[edge.Source] = append(byNode[edge.Source], edge)
		byNode[edge.Target] = append(byNode[edge.Target], edge)
	}
	kept := make(map[string]bool)
	for _, nodeEdges := range byNode {
		sort.SliceStable(nodeEdges, func(i, j int) bool {
			a, b := nodeEdges[i], nodeEdges[j]
			if a.Score != b.Score {
				return a.Score > b.Score
			}
			if a.Weight != b.Weight {
				return a.Weight > b.Weight
			}
			return compareText(edgeKey(a), edgeKey(b)) < 0
		})
		limit := min(maxDegree, len(nodeEdges))
		for _, edge := range nodeEdges[:max(limit, 0)] {
			kept[edgeKey(edge)] = true
		}
	}
	result := make([]ScoredEdge, 0, len(edges))
	for _, edge := range edges {
		if kept[edgeKey(edge)] {
			result = append(result, edge)
		}
	}
	return result
}

func buildAdjacency(nodeIDs []string, edges []ScoredEdge) map[string]map[string]float64 {
	adjacency := make(map[string]map[string]float64, len(nodeIDs))
	for _, id := range nodeIDs {
		adjacency[id] = make(map[string]float64)
	}
	for _, edge := range edges {
		sourceMap, sourceOK := adjacency[edge.Source]
		targetMap, targetOK := adjacency[edge.Target]
		if !sourceOK || !targetOK {
			continue
		}
		sourceMap[edge.Target] = edge.Score
		targetMap[edge.Source] = edge.Score
	}
	return adjacency
}

func sortedNeighborWeights(neighbors map[string]float64) []float64 {
	if len(neighbors) == 0 {
		return nil
	}
	keys := make([]string, 0, len(neighbors))
	for key := range neighbors {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i] != keys[j] {
			return keys[i] < keys[j]
		}
		return false
	})
	weights := make([]float64, len(keys))
	for i, key := range keys {
		weights[i] = neighbors[key]
	}
	return weights
}

func sumValues(values []float64) float64 {
	total := 0.0
	for _, value := range values {
		total += value
	}
	return total
}

// DetectCommunities is Kiwi's deterministic Louvain-style pass followed by
// merging tiny groups into their strongest neighbour.
func DetectCommunities(nodeIDs []string, edges []ScoredEdge) map[string]int {
	if len(nodeIDs) == 0 {
		return map[string]int{}
	}
	adjacency := buildAdjacency(nodeIDs, edges)
	strength := make(map[string]float64, len(nodeIDs))
	totalStrength := 0.0
	for _, id := range nodeIDs {
		value := sumValues(sortedNeighborWeights(adjacency[id]))
		strength[id] = value
		totalStrength += value
	}

	orderedNodes := append([]string(nil), nodeIDs...)
	sort.SliceStable(orderedNodes, func(i, j int) bool {
		a, b := orderedNodes[i], orderedNodes[j]
		if strength[a] != strength[b] {
			return strength[a] > strength[b]
		}
		return compareText(a, b) < 0
	})
	community := make(map[string]int, len(nodeIDs))
	communityStrength := make(map[int]float64, len(nodeIDs))
	for index, id := range nodeIDs {
		community[id] = index
		communityStrength[index] = strength[id]
	}

	if totalStrength > 0 {
		for pass := 0; pass < 16; pass++ {
			moved := false
			for _, node := range orderedNodes {
				nodeStrength := strength[node]
				if nodeStrength == 0 {
					continue
				}
				current := community[node]
				communityStrength[current] -= nodeStrength
				weightsByCommunity := map[int]float64{current: 0}
				neighbors := adjacency[node]
				neighborKeys := make([]string, 0, len(neighbors))
				for neighbor := range neighbors {
					neighborKeys = append(neighborKeys, neighbor)
				}
				sort.Strings(neighborKeys)
				for _, neighbor := range neighborKeys {
					candidate := community[neighbor]
					weightsByCommunity[candidate] += neighbors[neighbor]
				}
				candidates := make([]int, 0, len(weightsByCommunity))
				for candidate := range weightsByCommunity {
					candidates = append(candidates, candidate)
				}
				sort.Ints(candidates)

				best := current
				bestGain := math.Inf(-1)
				for _, candidate := range candidates {
					insideWeight := weightsByCommunity[candidate]
					gain := insideWeight - (communityResolution*nodeStrength*communityStrength[candidate])/totalStrength
					if gain > bestGain+1e-12 || (math.Abs(gain-bestGain) <= 1e-12 && candidate < best) {
						best = candidate
						bestGain = gain
					}
				}
				community[node] = best
				communityStrength[best] += nodeStrength
				if best != current {
					moved = true
				}
			}
			if !moved {
				break
			}
		}
	}

	var isolated []string
	groups := make(map[int][]string)
	var groupOrder []int
	for _, id := range nodeIDs {
		key := community[id]
		if _, ok := groups[key]; !ok {
			groupOrder = append(groupOrder, key)
		}
		groups[key] = append(groups[key], id)
	}
	for _, key := range groupOrder {
		members := groups[key]
		if len(members) >= 3 {
			continue
		}
		neighbourWeights := make(map[int]float64)
		for _, member := range members {
			neighbors := adjacency[member]
			neighborKeys := make([]string, 0, len(neighbors))
			for neighbor := range neighbors {
				neighborKeys = append(neighborKeys, neighbor)
			}
			sort.Strings(neighborKeys)
			for _, neighbor := range neighborKeys {
				candidate := community[neighbor]
				if candidate != community[member] {
					neighbourWeights[candidate] += neighbors[neighbor]
				}
			}
		}
		bestNeighbour := -1
		bestWeight := math.Inf(-1)
		hasNeighbour := false
		for candidate, weight := range neighbourWeights {
			if !hasNeighbour || weight > bestWeight || (weight == bestWeight && candidate < bestNeighbour) {
				bestNeighbour, bestWeight, hasNeighbour = candidate, weight, true
			}
		}
		if !hasNeighbour {
			isolated = append(isolated, members...)
		} else {
			for _, member := range members {
				community[member] = bestNeighbour
			}
		}
	}
	if len(isolated) > 0 {
		isolatedCommunity := 0
		first := true
		for _, value := range community {
			if first || value > isolatedCommunity {
				isolatedCommunity = value
				first = false
			}
		}
		if isolatedCommunity < 0 {
			isolatedCommunity = 0
		}
		isolatedCommunity++
		for _, id := range isolated {
			community[id] = isolatedCommunity
		}
	}
	return community
}

type communityGroup struct {
	oldID   int
	total   int
	first   string
	members []string
}

func remapCommunities(community map[string]int, nodeIDs []string, tagCounts map[string]int) map[string]int {
	groups := make(map[int]*communityGroup)
	for _, id := range nodeIDs {
		key := community[id]
		group, ok := groups[key]
		if !ok {
			group = &communityGroup{oldID: key, first: id}
			groups[key] = group
		}
		group.members = append(group.members, id)
		group.total += tagCounts[id]
		if compareText(id, group.first) < 0 {
			group.first = id
		}
	}
	ordered := make([]*communityGroup, 0, len(groups))
	for _, group := range groups {
		ordered = append(ordered, group)
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if a.total != b.total {
			return a.total > b.total
		}
		return compareText(a.first, b.first) < 0
	})
	remap := make(map[int]int, len(ordered))
	for index, group := range ordered {
		remap[group.oldID] = index
	}
	result := make(map[string]int, len(nodeIDs))
	for _, id := range nodeIDs {
		result[id] = remap[community[id]]
	}
	return result
}

func splitLinksByCommunity(links []ScoredEdge, communities map[string]int) ([]ScoredEdge, []ScoredEdge) {
	inCommunity := make([]ScoredEdge, 0, len(links))
	between := make([]ScoredEdge, 0)
	for _, link := range links {
		if communities[link.Source] == communities[link.Target] {
			inCommunity = append(inCommunity, link)
		} else {
			between = append(between, link)
		}
	}
	return inCommunity, between
}

func atlasNodeRadius(node *TagNetworkNode) float64 {
	return 6 + math.Sqrt(math.Max(node.Val, 1))*2
}

func createCircleHull(cx, cy, radius float64) []AtlasPoint {
	hull := make([]AtlasPoint, hullPointCount)
	for index := 0; index < hullPointCount; index++ {
		angle := float64(index) / float64(hullPointCount) * math.Pi * 2
		hull[index] = AtlasPoint{X: cx + math.Cos(angle)*radius, Y: cy + math.Sin(angle)*radius}
	}
	return hull
}

func layoutCommunityMembers(members []*TagNetworkNode) float64 {
	ordered := append([]*TagNetworkNode(nil), members...)
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i], ordered[j]
		if a.Strength != b.Strength {
			return a.Strength > b.Strength
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return compareText(a.ID, b.ID) < 0
	})
	radius := float64(memberBaseRadius)
	for index, node := range ordered {
		if index == 0 {
			node.X, node.Y = 0, 0
		} else {
			angle := float64(index) * goldenAngle
			distance := memberBaseDistance + math.Sqrt(float64(index))*memberDistanceGrowth
			node.X = math.Cos(angle) * distance
			node.Y = math.Sin(angle) * distance
		}
		radius = math.Max(radius, math.Hypot(node.X, node.Y)+atlasNodeRadius(node)+memberHullPadding)
	}
	return radius
}

type clusterLayoutEntry struct {
	id         int
	members    []*TagNetworkNode
	radius     float64
	totalItems int
	topTag     *TagNetworkNode
	cx         float64
	cy         float64
}

func placeClusters(entries []*clusterLayoutEntry) {
	placed := make([]*clusterLayoutEntry, 0, len(entries))
	for index, entry := range entries {
		var cx, cy float64
		if index > 0 {
			for attempt := 1; attempt <= clusterAttemptLimit; attempt++ {
				angle := float64(attempt) * goldenAngle
				distance := clusterPlacementStep*math.Sqrt(float64(attempt)) + entry.radius
				candidateX := math.Cos(angle) * distance
				candidateY := math.Sin(angle) * distance
				overlaps := false
				for _, item := range placed {
					if math.Hypot(item.cx-candidateX, item.cy-candidateY) < item.radius+entry.radius+clusterOverlapMargin {
						overlaps = true
						break
					}
				}
				if !overlaps {
					cx, cy = candidateX, candidateY
					break
				}
			}
		}
		entry.cx, entry.cy = cx, cy
		placed = append(placed, entry)
	}
}

func layoutGraph(nodes []TagNetworkNode) []TagNetworkCluster {
	byCommunity := make(map[int][]*TagNetworkNode)
	var communityOrder []int
	for i := range nodes {
		node := &nodes[i]
		if _, ok := byCommunity[node.Community]; !ok {
			communityOrder = append(communityOrder, node.Community)
		}
		byCommunity[node.Community] = append(byCommunity[node.Community], node)
	}
	entries := make([]*clusterLayoutEntry, 0, len(communityOrder))
	for _, id := range communityOrder {
		members := byCommunity[id]
		radius := layoutCommunityMembers(members)
		totalItems := 0
		for _, node := range members {
			totalItems += node.Count
		}
		topTag := members[0]
		for _, node := range members[1:] {
			if node.Count > topTag.Count ||
				(node.Count == topTag.Count && node.Strength > topTag.Strength) ||
				(node.Count == topTag.Count && node.Strength == topTag.Strength && compareText(node.ID, topTag.ID) < 0) {
				topTag = node
			}
		}
		entries = append(entries, &clusterLayoutEntry{
			id: id, members: members, radius: radius, totalItems: totalItems, topTag: topTag,
		})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.totalItems != b.totalItems {
			return a.totalItems > b.totalItems
		}
		return compareText(a.topTag.ID, b.topTag.ID) < 0
	})
	placeClusters(entries)

	clusters := make([]TagNetworkCluster, 0, len(entries))
	for _, entry := range entries {
		for _, node := range entry.members {
			node.X += entry.cx
			node.Y += entry.cy
			node.FX = node.X
			node.FY = node.Y
		}
		clusters = append(clusters, TagNetworkCluster{
			ID:         entry.id,
			Color:      getCommunityColor(entry.id),
			Hull:       createCircleHull(entry.cx, entry.cy, entry.radius),
			NodeCount:  len(entry.members),
			Label:      entry.topTag.ID,
			LabelCount: entry.topTag.Count,
			TotalItems: entry.totalItems,
			Radius:     entry.radius,
			CX:         entry.cx,
			CY:         entry.cy,
		})
	}
	return clusters
}

// categoryName normalises a snapshot's tag category; a tag whose category is
// missing counts as Monbooru's default category.
func categoryName(category string) string {
	name := strings.ToLower(strings.TrimSpace(category))
	if name == "" {
		return defaultUnknownCategory
	}
	return name
}

// normalizeCategories trims, lower-cases, dedupes and sorts a category list.
func normalizeCategories(categories []string) []string {
	seen := make(map[string]bool, len(categories))
	out := make([]string, 0, len(categories))
	for _, raw := range categories {
		name := strings.ToLower(strings.TrimSpace(raw))
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// categorySet turns resolved categories into a lookup set. A nil list keeps the
// built-in defaults so options built without ResolveOptions still show tags.
func categorySet(categories []string) map[string]bool {
	list := categories
	if list == nil {
		list = defaultCategories
	}
	set := make(map[string]bool, len(list))
	for _, name := range list {
		set[name] = true
	}
	return set
}

func categoryOptionsList(options []TagCategory) []TagCategory {
	if options == nil {
		return []TagCategory{}
	}
	return options
}

func emptyGraph(prunedMegaTags, libraryTags, mappableTags int, buildMs int64, categoryOptions []TagCategory) TagNetworkGraph {
	return TagNetworkGraph{
		Version:     graphVersion,
		GeneratedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		Nodes:       []TagNetworkNode{},
		Links:       []ScoredEdge{},
		InterLinks:  []ScoredEdge{},
		Clusters:    []TagNetworkCluster{},
		Stats: TagNetworkStats{
			PrunedMegaTags: prunedMegaTags,
			LibraryTags:    libraryTags,
			MappableTags:   mappableTags,
			BuildMs:        buildMs,
		},
		Categories:      map[string]string{},
		CategoryOptions: categoryOptionsList(categoryOptions),
	}
}

// countMappableTags counts the tags a graph can actually draw: the non-mega
// part of the scanned candidate pool (or the whole library for snapshots made
// without a scan pool), restricted to the selected tag categories.
func countMappableTags(snapshot *TagNetworkSnapshot, megaTags map[string]bool, allowed map[string]bool) int {
	count := 0
	if len(snapshot.ScanTags) > 0 {
		for _, tag := range snapshot.ScanTags {
			if !megaTags[tag] && allowed[categoryName(snapshot.Categories[tag])] {
				count++
			}
		}
		return count
	}
	for tag := range snapshot.TagCounts {
		if !megaTags[tag] && allowed[categoryName(snapshot.Categories[tag])] {
			count++
		}
	}
	return count
}

// BuildTagNetworkGraph turns one snapshot into the placed, scored graph.
func BuildTagNetworkGraph(snapshot *TagNetworkSnapshot, options TagNetworkOptions) TagNetworkGraph {
	startedAt := time.Now()
	tagCounts := snapshot.TagCounts
	totalPhotos := snapshot.TotalPhotos
	allowed := categorySet(options.Categories)
	megaTags := PruneMegaTags(tagCounts, totalPhotos, options.MegaTagPct)
	libraryTags := len(tagCounts)
	mappableTags := countMappableTags(snapshot, megaTags, allowed)

	// A proportional scope turns the cap into a share of the mappable tags so
	// the presets grow and shrink with the library; MaxNodes stays the ceiling
	// and ScopeMin keeps small libraries readable. ScopeMinPct caps that floor
	// at a share of the pool so it cannot swallow a small library whole, and a
	// share below 1 leaves at least one tag for the broader presets.
	maxNodes := options.MaxNodes
	if options.ScopePct > 0 {
		floor := options.ScopeMin
		if options.ScopeMinPct > 0 {
			floor = min(floor, int(math.Ceil(float64(mappableTags)*options.ScopeMinPct)))
		}
		target := int(math.Ceil(float64(mappableTags) * options.ScopePct))
		target = max(target, floor)
		target = min(target, options.MaxNodes)
		if options.ScopePct < 1 {
			target = min(target, mappableTags-1)
		}
		target = min(max(target, 1), maxAtlasNodes)
		maxNodes = target
	}

	type countedTag struct {
		tag   string
		count int
	}
	qualifying := make([]countedTag, 0, len(tagCounts))
	for tag, count := range tagCounts {
		if count >= options.MinTagCount && !megaTags[tag] && allowed[categoryName(snapshot.Categories[tag])] {
			qualifying = append(qualifying, countedTag{tag, count})
		}
	}
	sort.SliceStable(qualifying, func(i, j int) bool {
		if qualifying[i].count != qualifying[j].count {
			return qualifying[i].count > qualifying[j].count
		}
		return compareText(qualifying[i].tag, qualifying[j].tag) < 0
	})
	if len(qualifying) > maxNodes {
		qualifying = qualifying[:max(maxNodes, 0)]
	}
	if len(qualifying) == 0 {
		return emptyGraph(len(megaTags), libraryTags, mappableTags, time.Since(startedAt).Milliseconds(), snapshot.CategoryOptions)
	}

	cappedTags := make(map[string]bool, len(qualifying))
	for _, entry := range qualifying {
		cappedTags[entry.tag] = true
	}
	candidateEdges := make([]TagCoOccurrence, 0, len(snapshot.RawEdges))
	for _, edge := range snapshot.RawEdges {
		if cappedTags[edge.Source] && cappedTags[edge.Target] {
			candidateEdges = append(candidateEdges, edge)
		}
	}
	scoredEdges := ScoreEdges(candidateEdges, tagCounts, totalPhotos, options.PMIThreshold, options.MinScore)
	sparseEdges := TopKSparsify(scoredEdges, options.MaxDegree)
	nodeIDs := make([]string, len(qualifying))
	for index, entry := range qualifying {
		nodeIDs[index] = entry.tag
	}
	communities := remapCommunities(DetectCommunities(nodeIDs, sparseEdges), nodeIDs, tagCounts)
	adjacency := buildAdjacency(nodeIDs, sparseEdges)
	maxCount := 1
	for _, entry := range qualifying {
		if entry.count > maxCount {
			maxCount = entry.count
		}
	}

	nodes := make([]TagNetworkNode, len(nodeIDs))
	for index, id := range nodeIDs {
		weights := sortedNeighborWeights(adjacency[id])
		strength := sumValues(weights)
		community := communities[id]
		count := tagCounts[id]
		nodes[index] = TagNetworkNode{
			ID:        id,
			Count:     count,
			Community: community,
			Color:     getCommunityColor(community),
			Val:       4 + math.Pow(float64(count)/float64(maxCount), 0.55)*24,
			Degree:    len(weights),
			Strength:  strength,
			Rank:      index + 1,
		}
	}
	linksInCommunity, linksBetweenCommunities := splitLinksByCommunity(sparseEdges, communities)
	clusters := layoutGraph(nodes)

	categories := make(map[string]string, len(nodes))
	for _, node := range nodes {
		if category, ok := snapshot.Categories[node.ID]; ok && category != "" {
			categories[node.ID] = category
		}
	}

	return TagNetworkGraph{
		Version:     graphVersion,
		GeneratedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		Nodes:       nodes,
		Links:       linksInCommunity,
		InterLinks:  linksBetweenCommunities,
		Clusters:    clusters,
		Stats: TagNetworkStats{
			Tags:           len(nodes),
			Links:          len(linksInCommunity),
			InterLinks:     len(linksBetweenCommunities),
			Communities:    len(clusters),
			PrunedMegaTags: len(megaTags),
			CandidateLinks: len(candidateEdges),
			LibraryTags:    libraryTags,
			MappableTags:   mappableTags,
			BuildMs:        time.Since(startedAt).Milliseconds(),
		},
		Categories:      categories,
		CategoryOptions: categoryOptionsList(snapshot.CategoryOptions),
	}
}

// ResolveOptions applies Kiwi's defaults and bounds to a query patch.
func ResolveOptions(patch TagNetworkOptionsPatch) TagNetworkOptions {
	options := TagNetworkOptions{
		MinTagCount:  defaultMinTagCount,
		MinWeight:    defaultMinWeight,
		MaxNodes:     defaultMaxNodes,
		MegaTagPct:   defaultMegaTagPct,
		PMIThreshold: defaultPMIThreshold,
		MinScore:     defaultMinScore,
		MaxDegree:    defaultMaxDegree,
	}
	if patch.MinTagCount != nil {
		options.MinTagCount = min(max(*patch.MinTagCount, 0), 1_000_000)
	}
	if patch.MinWeight != nil {
		options.MinWeight = min(max(*patch.MinWeight, 1), 1_000_000)
	}
	if patch.MaxNodes != nil {
		options.MaxNodes = min(max(*patch.MaxNodes, 2), maxAtlasNodes)
	}
	if patch.ScopePct != nil {
		options.ScopePct = clampFloat(*patch.ScopePct, 0, 1)
	}
	if patch.ScopeMin != nil {
		options.ScopeMin = min(max(*patch.ScopeMin, 0), maxAtlasNodes)
	}
	if patch.ScopeMinPct != nil {
		options.ScopeMinPct = clampFloat(*patch.ScopeMinPct, 0, 1)
	}
	if patch.MegaTagPct != nil {
		options.MegaTagPct = clampFloat(*patch.MegaTagPct, 0, 1)
	}
	if patch.PMIThreshold != nil {
		options.PMIThreshold = clampFloat(*patch.PMIThreshold, -50, 50)
	}
	if patch.MinScore != nil {
		options.MinScore = clampFloat(*patch.MinScore, 0, 1)
	}
	if patch.MaxDegree != nil {
		options.MaxDegree = min(max(*patch.MaxDegree, 1), 50)
	}
	if patch.Categories == nil {
		options.Categories = append([]string(nil), defaultCategories...)
	} else {
		options.Categories = normalizeCategories(*patch.Categories)
	}
	return options
}

func graphCacheKey(options TagNetworkOptions) string {
	return fmt.Sprintf("%d:%d:%d:%d:%g:%d:%g:%g:%g:%g:%d:%s",
		graphVersion, options.MinTagCount, options.MinWeight, options.MaxNodes,
		options.ScopePct, options.ScopeMin, options.ScopeMinPct,
		options.MegaTagPct, options.PMIThreshold, options.MinScore, options.MaxDegree,
		strings.Join(options.Categories, ","))
}

// snapshotFor applies a minWeight to the shared snapshot, mirroring Kiwi's
// capped, weight-ordered candidate edge query.
func (snapshot *TagNetworkSnapshot) snapshotFor(minWeight int) *TagNetworkSnapshot {
	edges := make([]TagCoOccurrence, 0, min(maxCandidateEdges, len(snapshot.RawEdges)))
	for _, edge := range snapshot.RawEdges {
		if edge.Weight < minWeight {
			continue
		}
		edges = append(edges, edge)
		if len(edges) >= maxCandidateEdges {
			break
		}
	}
	return &TagNetworkSnapshot{
		TagCounts:       snapshot.TagCounts,
		TotalPhotos:     snapshot.TotalPhotos,
		RawEdges:        edges,
		Categories:      snapshot.Categories,
		CategoryOptions: snapshot.CategoryOptions,
		ScanTags:        snapshot.ScanTags,
	}
}

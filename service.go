package main

import (
	"context"
	"sort"
	"sync"
	"time"

	monplug "github.com/monbooru/registry/sdk/go"
)

const (
	snapshotTTL      = 10 * time.Minute
	graphTTL         = 30 * time.Minute
	maxSnapshotPairs = maxCandidateEdges
	maxScanTags      = maxAtlasNodes
)

type snapshotEntry struct {
	data       *TagNetworkSnapshot
	expiresAt  time.Time
	lastAccess time.Time
	building   chan struct{}
}

type graphEntry struct {
	data       *TagNetworkGraph
	expiresAt  time.Time
	lastAccess time.Time
	building   chan struct{}
}

type galleryCache struct {
	mu     sync.Mutex
	snap   *snapshotEntry
	graphs map[string]*graphEntry
}

// atlasService scans a gallery once, then builds and caches graphs from that
// snapshot. Concurrent requests for the same snapshot or graph share a build.
type atlasService struct {
	plugin    *monplug.Plugin
	mu        sync.Mutex
	galleries map[string]*galleryCache
}

func newAtlasService(p *monplug.Plugin) *atlasService {
	return &atlasService{plugin: p, galleries: make(map[string]*galleryCache)}
}

func (s *atlasService) cacheFor(gallery string) *galleryCache {
	s.mu.Lock()
	defer s.mu.Unlock()
	cache, ok := s.galleries[gallery]
	if !ok {
		cache = &galleryCache{graphs: make(map[string]*graphEntry)}
		s.galleries[gallery] = cache
	}
	return cache
}

func (s *atlasService) getSnapshot(ctx context.Context, gallery string, force bool) (*TagNetworkSnapshot, error) {
	for {
		cache := s.cacheFor(gallery)
		cache.mu.Lock()
		now := time.Now()
		if force {
			// Old builders may still finish for their own callers, but nothing
			// they produce is stored: this request starts from fresh data.
			cache.snap = nil
			cache.graphs = make(map[string]*graphEntry)
			force = false
		}
		if entry := cache.snap; entry != nil {
			if entry.building != nil {
				wait := entry.building
				cache.mu.Unlock()
				select {
				case <-wait:
					continue
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			if entry.data != nil && now.Before(entry.expiresAt) {
				entry.lastAccess = now
				data := entry.data
				cache.mu.Unlock()
				return data, nil
			}
		}
		entry := &snapshotEntry{building: make(chan struct{}), lastAccess: now}
		cache.snap = entry
		cache.mu.Unlock()

		data, err := s.scan(ctx, gallery)

		cache.mu.Lock()
		if cache.snap == entry {
			if err != nil {
				cache.snap = nil
			} else {
				entry.data = data
				entry.expiresAt = time.Now().Add(snapshotTTL)
				entry.lastAccess = time.Now()
			}
		}
		wait := entry.building
		entry.building = nil
		close(wait)
		cache.mu.Unlock()
		return data, err
	}
}

func trimGraphCacheLocked(cache *galleryCache) {
	for len(cache.graphs) > maxGraphCacheEntries {
		var oldestKey string
		var oldest *graphEntry
		for key, entry := range cache.graphs {
			if entry.building != nil {
				continue
			}
			if oldest == nil || entry.lastAccess.Before(oldest.lastAccess) {
				oldestKey, oldest = key, entry
			}
		}
		if oldest == nil {
			return
		}
		delete(cache.graphs, oldestKey)
	}
}

func (s *atlasService) getGraph(ctx context.Context, gallery string, options TagNetworkOptions, force bool) (*TagNetworkGraph, error) {
	key := graphCacheKey(options)
	for {
		cache := s.cacheFor(gallery)
		cache.mu.Lock()
		now := time.Now()
		if force {
			cache.snap = nil
			cache.graphs = make(map[string]*graphEntry)
			force = false
		}
		if entry := cache.graphs[key]; entry != nil {
			if entry.building != nil {
				wait := entry.building
				cache.mu.Unlock()
				select {
				case <-wait:
					continue
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			if entry.data != nil && now.Before(entry.expiresAt) {
				entry.lastAccess = now
				data := entry.data
				cache.mu.Unlock()
				return data, nil
			}
		}
		entry := &graphEntry{building: make(chan struct{}), lastAccess: now}
		cache.graphs[key] = entry
		cache.mu.Unlock()

		snapshot, err := s.getSnapshot(ctx, gallery, false)
		var graph TagNetworkGraph
		if err == nil {
			graph = BuildTagNetworkGraph(snapshot.snapshotFor(options.MinWeight), options)
		}

		cache.mu.Lock()
		if err != nil {
			if cache.graphs[key] == entry {
				delete(cache.graphs, key)
			}
		} else {
			entry.data = &graph
			entry.expiresAt = time.Now().Add(graphTTL)
			entry.lastAccess = time.Now()
		}
		wait := entry.building
		entry.building = nil
		close(wait)
		trimGraphCacheLocked(cache)
		cache.mu.Unlock()
		if err != nil {
			return nil, err
		}
		return &graph, nil
	}
}

// hostCategory is one entry of Monbooru's GET /api/v1/categories answer.
type hostCategory struct {
	Name     string `json:"name"`
	Color    string `json:"color"`
	Position int    `json:"position"`
}

// fallbackCategories mirrors Monbooru's built-in tag categories and colours,
// used when the host cannot be asked for its list.
var fallbackCategories = []hostCategory{
	{Name: "rating", Color: "#996666", Position: 0},
	{Name: "year", Color: "#4a8fa8", Position: 1},
	{Name: "meta", Color: "#ffaa00", Position: 2},
	{Name: "medium", Color: "#7d4fbf", Position: 3},
	{Name: "person", Color: "#b85c9e", Position: 4},
	{Name: "artist", Color: "#cc0000", Position: 5},
	{Name: "copyright", Color: "#aa00aa", Position: 6},
	{Name: "character", Color: "#00aa00", Position: 7},
	{Name: "species", Color: "#ed5d1f", Position: 8},
	{Name: "general", Color: "#3d90e3", Position: 9},
}

// categoryOptions reads the gallery's tag categories from Monbooru and counts
// how many library tags each one holds. If the host cannot be asked, the
// built-in categories are listed instead.
func (s *atlasService) categoryOptions(ctx context.Context, gallery string, counts map[string]int, categories map[string]string) []TagCategory {
	listed := make([]hostCategory, 0, len(fallbackCategories))
	if err := s.plugin.Call(ctx, "GET", "/categories"+monplug.In(gallery), nil, &listed); err != nil || len(listed) == 0 {
		listed = fallbackCategories
	}
	tagsPerCategory := make(map[string]int)
	for tag := range counts {
		tagsPerCategory[categoryName(categories[tag])]++
	}
	sort.SliceStable(listed, func(i, j int) bool { return listed[i].Position < listed[j].Position })
	options := make([]TagCategory, 0, len(listed))
	seen := make(map[string]bool, len(listed))
	for _, category := range listed {
		name := categoryName(category.Name)
		if seen[name] {
			continue
		}
		seen[name] = true
		options = append(options, TagCategory{Name: name, Color: category.Color, Tags: tagsPerCategory[name]})
	}
	// Categories used by tags but missing from the host list still get a switch.
	extra := make([]string, 0, 2)
	for name := range tagsPerCategory {
		if !seen[name] {
			extra = append(extra, name)
		}
	}
	sort.Strings(extra)
	for _, name := range extra {
		options = append(options, TagCategory{Name: name, Tags: tagsPerCategory[name]})
	}
	return options
}

// scan walks every image twice: first for tag counts and categories, then for
// co-occurrence weights among the most-used tags.
func (s *atlasService) scan(ctx context.Context, gallery string) (*TagNetworkSnapshot, error) {
	counts := make(map[string]int)
	categories := make(map[string]string)
	totalPhotos := 0

	for img, err := range s.plugin.Images(ctx, gallery, "") {
		if err != nil {
			return nil, err
		}
		totalPhotos++
		for _, tag := range img.Tags {
			if tag.Name == "" {
				continue
			}
			counts[tag.Name]++
			if _, seen := categories[tag.Name]; !seen {
				categories[tag.Name] = tag.Category
			}
		}
	}

	snapshot := &TagNetworkSnapshot{
		TagCounts:       counts,
		TotalPhotos:     totalPhotos,
		RawEdges:        []TagCoOccurrence{},
		Categories:      categories,
		CategoryOptions: s.categoryOptions(ctx, gallery, counts, categories),
	}
	if totalPhotos == 0 || len(counts) == 0 {
		return snapshot, nil
	}

	type countedTag struct {
		tag   string
		count int
	}
	ordered := make([]countedTag, 0, len(counts))
	for tag, count := range counts {
		ordered = append(ordered, countedTag{tag, count})
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].count != ordered[j].count {
			return ordered[i].count > ordered[j].count
		}
		return compareText(ordered[i].tag, ordered[j].tag) < 0
	})
	if len(ordered) > maxScanTags {
		ordered = ordered[:maxScanTags]
	}
	isCandidate := make(map[string]bool, len(ordered))
	scanTags := make([]string, len(ordered))
	for i, entry := range ordered {
		isCandidate[entry.tag] = true
		scanTags[i] = entry.tag
	}
	snapshot.ScanTags = scanTags

	pairWeights := make(map[[2]string]int)
	for img, err := range s.plugin.Images(ctx, gallery, "") {
		if err != nil {
			return nil, err
		}
		names := make([]string, 0, len(img.Tags))
		seen := make(map[string]bool, len(img.Tags))
		for _, tag := range img.Tags {
			if tag.Name == "" || !isCandidate[tag.Name] || seen[tag.Name] {
				continue
			}
			seen[tag.Name] = true
			names = append(names, tag.Name)
		}
		if len(names) < 2 {
			continue
		}
		for i := 0; i < len(names); i++ {
			for j := i + 1; j < len(names); j++ {
				a, b := names[i], names[j]
				if a > b {
					a, b = b, a
				}
				pairWeights[[2]string{a, b}]++
			}
		}
	}

	edges := make([]TagCoOccurrence, 0, len(pairWeights))
	for pair, weight := range pairWeights {
		edges = append(edges, TagCoOccurrence{Source: pair[0], Target: pair[1], Weight: weight})
	}
	sort.Slice(edges, func(i, j int) bool {
		a, b := edges[i], edges[j]
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		return a.Target < b.Target
	})
	if len(edges) > maxSnapshotPairs {
		edges = edges[:maxSnapshotPairs]
	}
	snapshot.RawEdges = edges
	return snapshot, nil
}

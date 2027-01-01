// Command tag-atlas is a Monbooru contract-2 plugin that serves an interactive
// Tag Atlas navigation page.
package main

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	monplug "github.com/monbooru/registry/sdk/go"
)

//go:embed templates static
var embedded embed.FS

var staticFS = mustSub(embedded, "static")

func mustSub(fsys fs.FS, dir string) fs.FS {
	sub, err := fs.Sub(fsys, dir)
	if err != nil {
		panic(err)
	}
	return sub
}

const panelPageSize = 48

type app struct {
	*monplug.Plugin
	page  *template.Template
	atlas *atlasService
}

type pageView struct {
	Gallery string
}

func main() {
	log.SetFlags(0)
	plugin := monplug.New()
	a := &app{
		Plugin: plugin,
		atlas:  newAtlasService(plugin),
		page:   template.Must(template.New("atlas.html").ParseFS(embedded, "templates/atlas.html")),
	}
	a.Handle("GET /atlas/{gallery}/", a.atlasPage)
	a.Handle("GET /atlas/{gallery}/static/{asset...}", a.staticAsset)
	a.Handle("GET /atlas/{gallery}/api/graph", a.graphAPI)
	a.Handle("GET /atlas/{gallery}/api/images", a.imagesAPI)
	if err := a.Run(); err != nil {
		log.Fatal(err)
	}
}

func (a *app) atlasPage(w http.ResponseWriter, r *http.Request) {
	gallery := r.PathValue("gallery")
	var body bytes.Buffer
	if err := a.page.Execute(&body, pageView{Gallery: gallery}); err != nil {
		log.Printf("atlas page: %v", err)
		http.Error(w, "The atlas page could not be rendered.", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(body.Bytes())
}

func (a *app) staticAsset(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("asset")
	if !fs.ValidPath(name) {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(staticFS, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	contentType := mime.TypeByExtension(path.Ext(name))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeJSONError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func intParam(values url.Values, name string) (*int, error) {
	raw := strings.TrimSpace(values.Get(name))
	if raw == "" {
		return nil, nil
	}
	number, err := strconv.Atoi(raw)
	if err != nil {
		return nil, fmt.Errorf("%s must be a whole number", name)
	}
	return &number, nil
}

func floatParam(values url.Values, name string) (*float64, error) {
	raw := strings.TrimSpace(values.Get(name))
	if raw == "" {
		return nil, nil
	}
	number, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return nil, fmt.Errorf("%s must be a number", name)
	}
	return &number, nil
}

func flagParam(values url.Values, name string) bool {
	switch strings.ToLower(strings.TrimSpace(values.Get(name))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func parseGraphOptions(values url.Values) (TagNetworkOptions, error) {
	var patch TagNetworkOptionsPatch
	var err error
	if patch.MinTagCount, err = intParam(values, "minTagCount"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.MinWeight, err = intParam(values, "minWeight"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.MaxNodes, err = intParam(values, "maxNodes"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.ScopePct, err = floatParam(values, "scopePct"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.ScopeMin, err = intParam(values, "scopeMin"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.ScopeMinPct, err = floatParam(values, "scopeMinPct"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.MegaTagPct, err = floatParam(values, "megaTagPct"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.PMIThreshold, err = floatParam(values, "pmiThreshold"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.MinScore, err = floatParam(values, "minScore"); err != nil {
		return TagNetworkOptions{}, err
	}
	if patch.MaxDegree, err = intParam(values, "maxDegree"); err != nil {
		return TagNetworkOptions{}, err
	}
	// Absent means the default categories; present (even empty) is an explicit
	// category choice, so "categories=" with nothing after it hides every tag.
	if values.Has("categories") {
		names := make([]string, 0, len(values["categories"]))
		for _, raw := range values["categories"] {
			names = append(names, strings.Split(raw, ",")...)
		}
		patch.Categories = &names
	}
	return ResolveOptions(patch), nil
}

func (a *app) graphAPI(w http.ResponseWriter, r *http.Request) {
	gallery := r.PathValue("gallery")
	options, err := parseGraphOptions(r.URL.Query())
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, err.Error())
		return
	}
	graph, err := a.atlas.getGraph(r.Context(), gallery, options, flagParam(r.URL.Query(), "refresh"))
	if err != nil {
		if errors.Is(err, r.Context().Err()) {
			return
		}
		log.Printf("graph %s: %v", gallery, err)
		writeJSONError(w, http.StatusBadGateway, "Could not read the library for the atlas: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, graph)
}

func needsSearchQuoting(name string) bool {
	for _, ch := range name {
		if ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' {
			continue
		}
		switch ch {
		case '_', '-', '.', '~', '*':
			continue
		default:
			return true
		}
	}
	return false
}

// tagSearchTerm turns a graph tag and its category into a Monbooru search
// term: plain for general tags, "category:name" for every other category.
func tagSearchTerm(category, name string) string {
	term := name
	if needsSearchQuoting(name) {
		escaped := strings.ReplaceAll(name, "\\", "\\\\")
		escaped = strings.ReplaceAll(escaped, "\"", "\\\"")
		term = "\"" + escaped + "\""
	}
	category = strings.ToLower(strings.TrimSpace(category))
	if category == "" || category == "general" || category == "tag" {
		return term
	}
	return category + ":" + term
}

type panelImage struct {
	ID        int64  `json:"id"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	FileType  string `json:"file_type"`
	Thumbnail string `json:"thumbnail"`
	Name      string `json:"name"`
}

type panelResponse struct {
	Images []panelImage `json:"images"`
	Total  int          `json:"total"`
	Page   int          `json:"page"`
}

func (a *app) imagesAPI(w http.ResponseWriter, r *http.Request) {
	gallery := r.PathValue("gallery")
	query := r.URL.Query()
	page := 1
	if raw := strings.TrimSpace(query.Get("page")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 {
			writeJSONError(w, http.StatusBadRequest, "page must be a positive whole number")
			return
		}
		page = parsed
	}

	var terms []string
	if tag := strings.TrimSpace(query.Get("tag")); tag != "" {
		terms = append(terms, tagSearchTerm(query.Get("category"), tag))
	} else {
		aTag := strings.TrimSpace(query.Get("a"))
		bTag := strings.TrimSpace(query.Get("b"))
		if aTag == "" || bTag == "" {
			writeJSONError(w, http.StatusBadRequest, "Give a tag, or both a and b.")
			return
		}
		terms = append(terms, tagSearchTerm(query.Get("ca"), aTag), tagSearchTerm(query.Get("cb"), bTag))
	}

	searchQuery := strings.Join(terms, " ")
	if visible := strings.TrimSpace(monplug.Visible(r)); visible != "" {
		searchQuery = strings.TrimSpace(searchQuery + " " + visible)
	}

	var answer struct {
		Results []struct {
			ID            int64  `json:"id"`
			Width         int    `json:"width"`
			Height        int    `json:"height"`
			FileType      string `json:"file_type"`
			ThumbnailURL  string `json:"thumbnail_url"`
			CanonicalPath string `json:"canonical_path"`
		} `json:"results"`
		Total int `json:"total"`
		Page  int `json:"page"`
	}
	route := "/images/search" + monplug.In(gallery) +
		"&limit=" + strconv.Itoa(panelPageSize) +
		"&page=" + strconv.Itoa(page) +
		"&sort=newest&order=desc&q=" + url.QueryEscape(searchQuery)
	if err := a.Call(r.Context(), "GET", route, nil, &answer); err != nil {
		if errors.Is(err, r.Context().Err()) {
			return
		}
		status := http.StatusBadGateway
		if monplug.StatusOf(err) == http.StatusBadRequest {
			status = http.StatusBadRequest
		}
		log.Printf("images %s %q: %v", gallery, searchQuery, err)
		writeJSONError(w, status, err.Error())
		return
	}

	out := panelResponse{Images: make([]panelImage, 0, len(answer.Results)), Total: answer.Total, Page: page}
	for _, image := range answer.Results {
		thumbnail := "/thumbnails/" + url.PathEscape(gallery) + "/" + strconv.FormatInt(image.ID, 10) + ".jpg"
		out.Images = append(out.Images, panelImage{
			ID:        image.ID,
			Width:     image.Width,
			Height:    image.Height,
			FileType:  image.FileType,
			Thumbnail: thumbnail,
			Name:      path.Base(strings.ReplaceAll(image.CanonicalPath, "\\", "/")),
		})
	}
	writeJSON(w, http.StatusOK, out)
}

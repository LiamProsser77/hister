package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/net/html"
	"gopkg.in/yaml.v3"

	"github.com/asciimoo/nogon/config"
	"github.com/asciimoo/nogon/server/document"
	"github.com/asciimoo/nogon/server/indexer"
	"github.com/asciimoo/nogon/server/indexer/searchschema"
	"github.com/asciimoo/nogon/server/metrics"
	"github.com/asciimoo/nogon/server/model"
	"github.com/asciimoo/nogon/server/testutil"
	"github.com/asciimoo/nogon/server/timeline"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func newPublicTokenTestServer(t *testing.T) (*config.Config, http.Handler) {
	return newTokenTestServer(t, true)
}

func newServerTestIndexer(t *testing.T, cfg *config.Config) *indexer.Indexer {
	t.Helper()
	idx, err := indexer.New(cfg)
	if err != nil {
		t.Fatalf("initialize test indexer: %v", err)
	}
	t.Cleanup(idx.Close)
	return idx
}

func newTokenTestServer(t *testing.T, public bool) (*config.Config, http.Handler) {
	return newTokenTestServerWithProfiler(t, public, false)
}

func newTokenTestServerWithProfiler(t *testing.T, public, profiler bool) (*config.Config, http.Handler) {
	t.Helper()
	cfg := testutil.Config(t)
	cfg.App.AccessToken = "secret"
	cfg.App.Public = public
	cfg.App.Profiler = profiler
	cfg.Server.Address = "127.0.0.1:4433"
	if err := cfg.UpdateBaseURL("http://127.0.0.1:4433"); err != nil {
		t.Fatal(err)
	}
	if err := cfg.SaveRules(); err != nil {
		t.Fatal(err)
	}
	cfg.Server.Database = "test.sqlite3"
	testutil.InitModelWithConfig(t, cfg)
	sessionStore = newSessionStore([]byte(strings.Repeat("x", 32)), cfg.BaseURL(""), sessionMaxAge)
	return cfg, registerEndpoints(cfg, newServerTestIndexer(t, cfg))
}

func TestOpenSearchContentType(t *testing.T) {
	_, handler := newTokenTestServer(t, false)
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/opensearch.xml", nil, nil)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /opensearch.xml status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Type"); got != "application/opensearchdescription+xml" {
		t.Fatalf("Content-Type = %q, want application/opensearchdescription+xml", got)
	}
	for _, want := range []string{"<ShortName>Nogon</ShortName>", "<Description>Search your history with Nogon</Description>"} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("OpenSearch metadata missing %q: %s", want, rec.Body.String())
		}
	}
}

func TestBasicSearchFormFindsIndexedDocument(t *testing.T) {
	cfg, handler := newPublicTokenTestServer(t)
	previousFiles := staticTextFiles
	staticTextFiles = make(map[string][]byte)
	t.Cleanup(func() { staticTextFiles = previousFiles })
	if err := parseStaticFiles(""); err != nil {
		t.Fatal(err)
	}

	const articleURL = "https://example.com/almanac"
	const otherURL = "https://example.com/cookbook"
	for _, doc := range []string{
		`{"url":"` + articleURL + `","title":"Coastal almanac","text":"Tide tables for December."}`,
		`{"url":"` + otherURL + `","title":"Winter recipes","text":"A collection of soups."}`,
	} {
		rec := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/add", strings.NewReader(doc), map[string]string{
			"Content-Type": "application/json", "Authorization": "Bearer " + cfg.App.AccessToken,
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("index fixture: status %d, body %s", rec.Code, rec.Body)
		}
	}

	getPage := func(target *url.URL) *goquery.Document {
		t.Helper()
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, target.String(), nil, nil)
		if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("GET %s: status %d, Content-Type %q, want an HTML page", target, rec.Code, rec.Header().Get("Content-Type"))
		}
		root, err := html.ParseWithOptions(rec.Body, html.ParseOptionEnableScripting(false))
		if err != nil {
			t.Fatal(err)
		}
		return goquery.NewDocumentFromNode(root)
	}

	basicURL, err := url.Parse(cfg.BaseURL("/basic"))
	if err != nil {
		t.Fatal(err)
	}
	input := getPage(basicURL).Find("form").Find(`input[type="search"], input[type="text"], input:not([type])`).First()
	name := input.AttrOr("name", "")
	if name == "" {
		t.Fatal("GET /basic has no search form with a named query field")
	}
	form := input.Closest("form")
	if method := form.AttrOr("method", "get"); !strings.EqualFold(method, http.MethodGet) {
		t.Fatalf("form method = %q, want GET", method)
	}
	action, err := basicURL.Parse(form.AttrOr("action", ""))
	if err != nil {
		t.Fatal(err)
	}
	if action.Scheme != basicURL.Scheme || action.Host != basicURL.Host {
		t.Fatalf("form submits to another origin: %s", action)
	}
	action.RawQuery = url.Values{name: {"tide"}}.Encode()
	results := getPage(action)
	if title := strings.TrimSpace(results.Find(`a[href="` + articleURL + `"]`).Text()); title != "Coastal almanac" {
		t.Errorf("result link to %s has text %q, want Coastal almanac", articleURL, title)
	}
	if results.Find(`a[href="`+otherURL+`"]`).Length() != 0 {
		t.Errorf("search for tide returned unrelated document %s", otherURL)
	}
}

func TestHomeSearchBeforeJavaScript(t *testing.T) {
	cfg := testutil.Config(t)
	cfg.App.RedirectOnNoResults = false
	previousFiles := staticTextFiles
	t.Cleanup(func() { staticTextFiles = previousFiles })

	const query = `"tides & <currents>"`
	for _, prefix := range []string{"", "/notes"} {
		if err := cfg.UpdateBaseURL("http://example.test" + prefix); err != nil {
			t.Fatal(err)
		}
		staticTextFiles = make(map[string][]byte)
		if err := parseStaticFiles(prefix); err != nil {
			t.Fatal(err)
		}
		handler := registerEndpoints(cfg, nil)
		bookmark := url.Values{"q": {query}, "sort": {"-date"}, "page_key": {"next+page"}}.Encode()
		for _, path := range []string{"/", "/?" + bookmark, "/history?" + bookmark, "/history?q=!!tides"} {
			rec := testutil.ServeHTTP(t, handler, http.MethodGet, prefix+path, nil, nil)
			root, err := html.ParseWithOptions(rec.Body, html.ParseOptionEnableScripting(false))
			if err != nil || rec.Code != http.StatusOK {
				t.Fatalf("GET %s%s: status %d, parse error %v", prefix, path, rec.Code, err)
			}
			doc := goquery.NewDocumentFromNode(root)
			scripts := doc.Find("script")
			if scripts.Length() == 0 || doc.Find("head link[rel=search]").AttrOr("href", "") != "opensearch.xml" {
				t.Fatalf("GET %s%s lost the app bootstrap or OpenSearch link", prefix, path)
			}
			scripts.Each(func(_ int, script *goquery.Selection) {
				nonce := script.AttrOr("nonce", "")
				if nonce == "" || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "'nonce-"+nonce+"'") {
					t.Errorf("GET %s%s: script without a matching CSP nonce", prefix, path)
				}
			})
			form := doc.Find("form[method=get]")
			refresh := doc.Find("head noscript meta[http-equiv=refresh]")
			links := doc.Find("body a[href^='" + prefix + "/basic?']")
			if strings.HasPrefix(path, "/history") {
				if form.Length()+refresh.Length()+links.Length() != 0 {
					t.Errorf("GET %s%s contains a search handoff", prefix, path)
				}
				continue
			}
			field := form.Find("input[name=q]")
			if form.AttrOr("action", "") != prefix+"/basic" || field.Length() != 1 || form.Find("button[type=submit]").Length() != 1 {
				t.Fatalf("GET %s%s has no usable basic search form", prefix, path)
			}
			if path == "/" {
				if field.AttrOr("value", "") != "" || refresh.Length()+links.Length() != 0 {
					t.Errorf("empty home search at %q redirects or contains a previous query", prefix)
				}
				continue
			}
			want := prefix + "/basic?" + bookmark
			if refresh.AttrOr("content", "") != "0; url="+want || links.AttrOr("href", "") != want {
				t.Errorf("bookmark at %q: refresh %q and link %q must lead to %q", prefix, refresh.AttrOr("content", ""), links.AttrOr("href", ""), want)
			}
			if field.AttrOr("value", "") != query || form.Find("input[name=sort]").AttrOr("value", "") != "-date" || form.Find("input[name=page_key]").Length() != 0 {
				t.Errorf("bookmark at %q has an incorrect editable search form", prefix)
			}
		}
	}
}

func TestBasicPagesExplainJavaScriptRequirement(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	previousFiles := staticTextFiles
	staticTextFiles = make(map[string][]byte)
	t.Cleanup(func() { staticTextFiles = previousFiles })
	if err := parseStaticFiles(""); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/basic", "/basic/login"} {
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, path, nil, nil)
		doc, err := goquery.NewDocumentFromReader(rec.Body)
		if err != nil || rec.Code != http.StatusOK {
			t.Fatalf("GET %s: status %d, parse error %v", path, rec.Code, err)
		}
		if !strings.Contains(doc.Find("main").Text(), "The full Nogon interface requires JavaScript.") {
			t.Errorf("GET %s is missing the JavaScript notice", path)
		}
	}
}

func TestBasicSearchLoadsAppStylesheetsWithoutJavaScript(t *testing.T) {
	cfg := testutil.Config(t)
	idx := newServerTestIndexer(t, cfg)
	previousFiles := staticTextFiles
	t.Cleanup(func() { staticTextFiles = previousFiles })

	for _, prefix := range []string{"", "/nogon"} {
		if err := cfg.UpdateBaseURL("http://example.test" + prefix); err != nil {
			t.Fatal(err)
		}
		staticTextFiles = make(map[string][]byte)
		if err := parseStaticFiles(prefix); err != nil {
			t.Fatal(err)
		}
		handler := registerEndpoints(cfg, idx)
		stylesheets := func(path string) []string {
			t.Helper()
			rec := testutil.ServeHTTP(t, handler, http.MethodGet, prefix+path, nil, nil)
			doc, err := goquery.NewDocumentFromReader(rec.Body)
			if err != nil || rec.Code != http.StatusOK {
				t.Fatalf("GET %s%s: status %d, parse error %v", prefix, path, rec.Code, err)
			}
			if path == "/basic" && doc.Find("script, link[rel~=modulepreload]").Length() > 0 {
				t.Error("basic search loads application scripts")
			}
			return doc.Find("head link[rel~=stylesheet][href]").Map(func(_ int, s *goquery.Selection) string {
				return s.AttrOr("href", "")
			})
		}
		want := stylesheets("/")
		got := stylesheets("/basic")
		if len(want) == 0 || !slices.Equal(got, want) {
			t.Fatalf("basic search stylesheets at %q = %v, want the app stylesheets %v", prefix, got, want)
		}
		for _, href := range got {
			rec := testutil.ServeHTTP(t, handler, http.MethodGet, href, nil, nil)
			if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/css") {
				t.Errorf("GET %s: status %d, Content-Type %q, want CSS", href, rec.Code, rec.Header().Get("Content-Type"))
			}
		}
	}
}

func TestBasicSearchRequiresSignInOnPrivateInstances(t *testing.T) {
	cfg, handler := newTokenTestServer(t, false)
	if err := model.UpdateHistory(0, "almanac", "https://example.com/private", "Private notes"); err != nil {
		t.Fatal(err)
	}
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/basic?q=almanac&token=unrelated", nil, nil)
	destination, err := url.Parse(rec.Header().Get("Location"))
	if err != nil || rec.Code != http.StatusFound || destination.Path != "/basic/login" || destination.IsAbs() || destination.Host != "" || destination.Query().Get("return_to") != "/basic?q=almanac" {
		t.Fatalf("private search returned status %d and Location %q, want local sign in", rec.Code, rec.Header().Get("Location"))
	}
	if strings.Contains(rec.Body.String(), "Private notes") {
		t.Fatal("private search disclosed a result before sign in")
	}
	rec = testutil.ServeHTTP(t, handler, http.MethodGet, "/basic?q=almanac", nil, map[string]string{"Authorization": "Bearer " + cfg.App.AccessToken})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Private notes") {
		t.Fatalf("authenticated search: status %d, body %s", rec.Code, rec.Body)
	}
}

func TestBasicSearchUsesReaderScopeAndAliases(t *testing.T) {
	_, handler, idx, admin := newUserDeletionTestServer(t)
	bob := testutil.CreateUser(t, "bob")
	if err := model.SaveUserRules(admin.ID, &config.Rules{Aliases: config.Aliases{"shelf": "title:almanac"}}); err != nil {
		t.Fatal(err)
	}
	for _, doc := range []*document.Document{
		{URL: "https://example.com/global", Title: "Town almanac"},
		{URL: "https://example.com/coast", Title: "Coastal almanac", UserID: admin.ID},
		{URL: "https://example.com/bob", Title: "Canal almanac", UserID: bob.ID},
		{URL: "https://example.com/cookbook", Title: "Cookbook", Text: "An almanac of soups"},
	} {
		doc.Processed = true
		if err := idx.Add(doc); err != nil {
			t.Fatal(err)
		}
	}
	const historyURL = "https://example.com/previously-opened"
	if err := model.UpdateHistory(0, "title:almanac", historyURL, "Private history"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		query, token string
		visible      []string
		hidden       []string
	}{
		{"title:almanac", "", []string{"Town almanac"}, []string{"Coastal almanac", "Canal almanac", "Cookbook", "Private history", historyURL}},
		{"shelf", admin.Token, []string{"Town almanac", "Coastal almanac"}, []string{"Canal almanac", "Cookbook"}},
		{"title:almanac", bob.Token, []string{"Town almanac", "Canal almanac"}, []string{"Coastal almanac", "Cookbook", "Private history", historyURL}},
	} {
		headers := map[string]string{}
		if tc.token != "" {
			headers["Authorization"] = "Bearer " + tc.token
		}
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/basic?q="+url.QueryEscape(tc.query), nil, headers)
		if rec.Code != http.StatusOK {
			t.Fatalf("search for %q: status %d", tc.query, rec.Code)
		}
		page, err := goquery.NewDocumentFromReader(rec.Body)
		if err != nil {
			t.Fatal(err)
		}
		if got := page.Find("form input[name=q]").AttrOr("value", ""); got != tc.query {
			t.Errorf("editable query = %q, want %q", got, tc.query)
		}
		for _, title := range tc.visible {
			if !strings.Contains(page.Find("a").Text(), title) {
				t.Errorf("search for %q missing %q", tc.query, title)
			}
		}
		for _, hidden := range tc.hidden {
			if strings.Contains(page.Text(), hidden) {
				t.Errorf("search for %q exposed %q", tc.query, hidden)
			}
		}
	}
}

func TestBasicSearchDisplaysExcerptsAndFilePathsAsText(t *testing.T) {
	cfg, handler, idx, _ := newUserDeletionTestServer(t)
	const passage = "tides at <em>Port & Pier</em>."
	for _, doc := range []*document.Document{
		{URL: "http://example.com/log", Title: "Captain's <em>log</em>"},
		{URL: "file:///archive/harbor.txt", Title: "Harbor log", Type: document.Local},
		{URL: "remote-file://boat/log.txt", Title: "Ship log", Type: document.RemoteFile},
	} {
		doc.Text = "Recorded " + passage + strings.Repeat(" More observations.", cfg.App.SnippetLength) + " End of the archive."
		doc.Processed = true
		if err := idx.AddDocument(doc); err != nil {
			t.Fatal(err)
		}
	}
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/basic?q=tides", nil, nil)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("basic search: status %d, headers %v", rec.Code, rec.Header())
	}
	page, err := goquery.NewDocumentFromReader(rec.Body)
	if err != nil {
		t.Fatal(err)
	}
	if links := page.Find("a[href]"); links.Length() != 1 || links.AttrOr("href", "") != "http://example.com/log" || links.Text() != "Captain's <em>log</em>" {
		t.Errorf("expected a single HTTP result link with the literal indexed title, got %q", links.Text())
	}
	text := page.Find("body").Text()
	for _, want := range []string{"Harbor log", "file:///archive/harbor.txt", "Ship log", "remote-file://boat/log.txt"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing file detail %q", want)
		}
	}
	if strings.Count(text, passage) != 3 || strings.Contains(text, "End of the archive.") || page.Find("em, mark").Length() != 0 {
		t.Errorf("expected a short plain text excerpt including the literal markup for each result, got %.1200q", text)
	}
}

func TestBasicSearchEmptyAndInvalidQueries(t *testing.T) {
	cfg, handler := newPublicTokenTestServer(t)
	cfg.App.RedirectOnNoResults = false
	for _, tc := range []struct {
		query   string
		status  int
		message string
	}{
		{"unmatched", http.StatusOK, "No results"},
		{`title:"unfinished`, http.StatusBadRequest, "at character"},
	} {
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/basic?q="+url.QueryEscape(tc.query), nil, nil)
		page, err := goquery.NewDocumentFromReader(rec.Body)
		if err != nil {
			t.Fatal(err)
		}
		if rec.Code != tc.status || !strings.Contains(page.Text(), tc.message) {
			t.Errorf("search for %q: status %d, want %d with message containing %q", tc.query, rec.Code, tc.status, tc.message)
		}
		if got := page.Find("form input[name=q]").AttrOr("value", ""); got != tc.query {
			t.Errorf("editable query = %q, want %q", got, tc.query)
		}
	}
}

func TestBasicSearchFollowsNextPage(t *testing.T) {
	cfg, _, idx, user := newUserDeletionTestServer(t)
	cfg.App.RedirectOnNoResults = true
	if err := cfg.UpdateBaseURL("http://example.test/notes"); err != nil {
		t.Fatal(err)
	}
	const query = "tides&ports"
	if err := model.SaveUserRules(user.ID, &config.Rules{Aliases: config.Aliases{query: "title:journal"}}); err != nil {
		t.Fatal(err)
	}
	var urls []string
	for i := range 40 {
		u := fmt.Sprintf("https://example.com/journal/%02d", i)
		urls = append(urls, u)
		if err := idx.AddDocument(&document.Document{URL: u, Title: "Journal", Updated: int64(100 + i), Processed: true}); err != nil {
			t.Fatal(err)
		}
	}
	if err := model.UpdateHistory(user.ID, query, urls[39], "Previously opened journal"); err != nil {
		t.Fatal(err)
	}
	handler := registerEndpoints(cfg, idx)
	headers := map[string]string{"Authorization": "Bearer " + user.Token}
	target := "/notes/basic?q=" + url.QueryEscape(query) + "&sort=-date"
	for i, want := range [][]string{append([]string{urls[39]}, urls[:20]...), urls[20:39], nil} {
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, target, nil, headers)
		if rec.Code != http.StatusOK {
			t.Fatalf("page %d: status %d, Location %q", i+1, rec.Code, rec.Header().Get("Location"))
		}
		page, err := goquery.NewDocumentFromReader(rec.Body)
		if err != nil {
			t.Fatal(err)
		}
		got := page.Find("li a").Map(func(_ int, a *goquery.Selection) string { return a.AttrOr("href", "") })
		if !slices.Equal(got, want) {
			t.Fatalf("page %d: got %d links, want %d in date order with the history result first and shown once", i+1, len(got), len(want))
		}
		form := page.Find("form")
		if form.AttrOr("action", "") != "/notes/basic" || form.Find("[name=page_key]").Length() > 0 || form.Find("[name=q]").AttrOr("value", "") != query {
			t.Fatalf("page %d: editing the original query must start a fresh search", i+1)
		}
		next := page.Find("a[rel=next]")
		if len(want) == 0 {
			if next.Length() != 0 || !strings.Contains(page.Text(), "No more results") {
				t.Fatal("expected the end of the search after two full index pages")
			}
			break
		}
		target = next.AttrOr("href", "")
		u, err := url.Parse(target)
		if err != nil || u.Path != "/notes/basic" || u.Query().Get("q") != query || u.Query().Get("sort") != "-date" || u.Query().Get("page_key") == "" {
			t.Fatalf("page %d: invalid Next page link %q", i+1, target)
		}
	}
}

func TestPublicModeConfigResponse(t *testing.T) {
	cfg, handler := newPublicTokenTestServer(t)
	cfg.App.ColorScheme = "dark"
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/config", nil, nil)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/config status = %d, want %d", rec.Code, http.StatusOK)
	}
	var body struct {
		Title          string                    `json:"title"`
		Subtitle       string                    `json:"subtitle"`
		ColorScheme    string                    `json:"colorScheme"`
		Public         bool                      `json:"public"`
		Authenticated  bool                      `json:"authenticated"`
		CanWrite       bool                      `json:"canWrite"`
		HistoryEnabled bool                      `json:"historyEnabled"`
		Search         searchschema.Capabilities `json:"search"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Title != "Nogon" {
		t.Fatalf("title = %q, want %q", body.Title, "Nogon")
	}
	if body.Subtitle != "Your own search engine" {
		t.Fatalf("subtitle = %q, want %q", body.Subtitle, "Your own search engine")
	}
	if body.ColorScheme != "dark" {
		t.Fatalf("colorScheme = %q, want %q", body.ColorScheme, "dark")
	}
	if !body.Public {
		t.Fatal("public = false, want true")
	}
	if body.Authenticated {
		t.Fatal("authenticated = true, want false")
	}
	if body.CanWrite {
		t.Fatal("canWrite = true, want false")
	}
	if body.HistoryEnabled {
		t.Fatal("historyEnabled = true, want false")
	}
	if body.Search.Version != searchschema.Version {
		t.Fatalf("search schema version = %d, want %d", body.Search.Version, searchschema.Version)
	}
	if len(body.Search.Facets) == 0 || len(body.Search.Sort.Options) == 0 {
		t.Fatal("search schema is missing facets or sort options")
	}
}

func TestServeConfigPreservesZeroSemanticDefaults(t *testing.T) {
	cfg := config.CreateDefaultConfig()
	cfg.SemanticSearch.SimilarityThreshold = 0
	cfg.SemanticSearch.SemanticWeight = 0
	rec := httptest.NewRecorder()
	serveConfig(&webContext{Request: httptest.NewRequest(http.MethodGet, "/api/config", nil), Response: rec, Config: cfg})
	var response map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"similarityThreshold", "semanticWeight"} {
		if string(response[key]) != "0" {
			t.Errorf("%s = %s, want 0", key, response[key])
		}
	}
}

func TestServeConfigShowSuggestions(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		t.Run(fmt.Sprint(enabled), func(t *testing.T) {
			cfg := config.CreateDefaultConfig()
			if err := yaml.Unmarshal(fmt.Appendf(nil, "app:\n  show_suggestions: %t\n", enabled), cfg); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			serveConfig(&webContext{
				Request:  httptest.NewRequest(http.MethodGet, "/api/config", nil),
				Response: rec,
				Config:   cfg,
			})
			var response struct {
				ShowSuggestions *bool `json:"showSuggestions"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if response.ShowSuggestions == nil || *response.ShowSuggestions != enabled {
				t.Fatalf("showSuggestions missing or incorrect: %s", rec.Body)
			}
		})
	}
}

func TestMetricsRequiresTokenAndHonorsBasePath(t *testing.T) {
	cfg := testutil.Config(t)
	cfg.App.AccessToken = "secret"
	cfg.Server.Metrics = true
	cfg.Server.Database = "test.sqlite3"
	if err := cfg.UpdateBaseURL("http://127.0.0.1:4433/nogon"); err != nil {
		t.Fatal(err)
	}
	if err := cfg.SaveRules(); err != nil {
		t.Fatal(err)
	}
	testutil.InitModelWithConfig(t, cfg)
	sessionStore = newSessionStore([]byte(strings.Repeat("x", 32)), cfg.BaseURL(""), sessionMaxAge)

	idx := newServerTestIndexer(t, cfg)
	m := metrics.New(context.Background(), idx)
	idx.SetMetrics(m)
	t.Cleanup(m.Stop)
	handler := registerEndpoints(cfg, idx)

	for _, tc := range []struct {
		name   string
		target string
		token  string
		status int
	}{
		{name: "unprefixed", target: "/metrics", status: http.StatusNotFound},
		{name: "anonymous", target: "/nogon/metrics", status: http.StatusForbidden},
		{name: "authenticated", target: "/nogon/metrics", token: "secret", status: http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			headers := map[string]string{}
			if tc.token != "" {
				headers["Authorization"] = "Bearer " + tc.token
			}
			rec := testutil.ServeHTTP(t, handler, http.MethodGet, tc.target, nil, headers)
			if rec.Code != tc.status {
				t.Fatalf("GET %s status = %d, want %d; body=%s", tc.target, rec.Code, tc.status, rec.Body)
			}
		})
	}

	docs := testutil.ServeHTTP(t, handler, http.MethodGet, "/nogon/api", nil, map[string]string{"Authorization": "Bearer secret"})
	if !apiDocsContain(t, docs.Body.Bytes(), "Metrics") {
		t.Fatal("API documentation does not include enabled Metrics endpoint")
	}
}

func TestAPIDocsHideDisabledMetrics(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api status = %d, want %d", rec.Code, http.StatusOK)
	}
	if apiDocsContain(t, rec.Body.Bytes(), "Metrics") {
		t.Fatal("API documentation includes disabled Metrics endpoint")
	}
}

func apiDocsContain(t *testing.T, body []byte, name string) bool {
	t.Helper()
	var endpoints []struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(body, &endpoints); err != nil {
		t.Fatalf("decode API documentation: %v", err)
	}
	for _, endpoint := range endpoints {
		if endpoint.Name == name {
			return true
		}
	}
	return false
}

func TestPublicModeAllowsDocumentedPublicRoutes(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	tests := []struct {
		name   string
		method string
		target string
		body   string
		want   int
	}{
		{name: "api docs", method: http.MethodGet, target: "/api", want: http.StatusOK},
		{name: "search", method: http.MethodGet, target: "/search?format=json", want: http.StatusBadRequest},
		{name: "legacy file path", method: http.MethodGet, target: "/api/file?path=/tmp/note.txt", want: http.StatusBadRequest},
		{name: "file", method: http.MethodGet, target: "/api/file?id=missing", want: http.StatusNotFound},
		{name: "mcp tools list", method: http.MethodPost, target: "/mcp", body: `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, want: http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var headers map[string]string
			if tt.target == "/mcp" {
				headers = mcpTestHeaders(nil)
			}
			rec := testutil.ServeHTTP(t, handler, tt.method, tt.target, strings.NewReader(tt.body), headers)

			if rec.Code != tt.want {
				t.Fatalf("%s %s status = %d, want %d; body=%s", tt.method, tt.target, rec.Code, tt.want, rec.Body.String())
			}
		})
	}
}

func TestPublicModeProtectsWriteRoutes(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	tests := []struct {
		name   string
		method string
		target string
		body   string
	}{
		{name: "delete", method: http.MethodPost, target: "/api/delete", body: `{"query":"*"}`},
		{name: "add", method: http.MethodPost, target: "/api/add", body: `{"url":"https://example.com"}`},
		{name: "rules", method: http.MethodGet, target: "/api/rules"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := testutil.ServeHTTP(t, handler, tt.method, tt.target, strings.NewReader(tt.body), nil)

			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s %s status = %d, want %d", tt.method, tt.target, rec.Code, http.StatusForbidden)
			}
		})
	}
}

func TestDeleteDocumentPreservesOtherOwnersCopiesAndHistory(t *testing.T) {
	_, handler, idx, admin := newUserDeletionTestServer(t)
	alice := testutil.CreateUser(t, "alice")
	const shared = "https://example.com/article?edition=1&part=2"
	for _, owner := range []uint{0, alice.ID, admin.ID} {
		if err := idx.Add(&document.Document{URL: shared, Title: "Article", Text: "Article body", UserID: owner, Processed: true}); err != nil {
			t.Fatal(err)
		}
		if err := model.UpdateHistory(owner, "article", shared, "Article"); err != nil {
			t.Fatal(err)
		}
	}
	remove := func(token, id string, dryRun bool, wantCount int) {
		t.Helper()
		body := fmt.Sprintf(`{"query":%q,"dry_run":%t}`, fmt.Sprintf("id:%q", id), dryRun)
		response := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/delete", strings.NewReader(body), map[string]string{
			"Authorization": "Bearer " + token, "Origin": "nogon://", "Content-Type": "application/json",
		})
		key := "deleted"
		if dryRun {
			key = "matched"
		}
		var counts map[string]int
		if err := json.Unmarshal(response.Body.Bytes(), &counts); response.Code != http.StatusOK || err != nil || len(counts) != 1 {
			t.Fatalf("delete %q: status %d, body %s", id, response.Code, response.Body)
		}
		if got, ok := counts[key]; !ok || got != wantCount {
			t.Fatalf("delete %q: %s = %v, want %d", id, key, counts, wantCount)
		}
	}
	check := func(owner uint, present bool) {
		t.Helper()
		if got := idx.GetByDocID(document.GetDocID(owner, shared)); (got != nil) != present {
			t.Errorf("owner %d document present = %t, want %t", owner, got != nil, present)
		}
		items, err := model.GetURLsByQuery(owner, "article")
		if err != nil || (present && (len(items) != 1 || items[0].URL != shared)) || (!present && len(items) != 0) {
			t.Errorf("owner %d history = %v, error = %v, want URL present = %t", owner, items, err, present)
		}
	}
	remove(admin.Token, "*", false, 0)
	remove(alice.Token, shared, false, 0)
	remove(alice.Token, document.GetDocID(admin.ID, shared), false, 0)
	remove(admin.Token, document.GetDocID(admin.ID, shared), true, 1)
	check(admin.ID, true)
	remove(admin.Token, document.GetDocID(admin.ID, shared), false, 1)
	check(admin.ID, false)
	check(alice.ID, true)
	check(0, true)
	remove(admin.Token, document.GetDocID(admin.ID, shared), false, 0)
	remove(alice.Token, document.GetDocID(alice.ID, shared), false, 1)
	check(alice.ID, false)
	check(0, true)
	remove(admin.Token, shared, false, 1)
	check(0, false)
}

func TestDeleteDocumentCanRetryAfterHistoryCleanupFailure(t *testing.T) {
	_, handler, idx, admin := newUserDeletionTestServer(t)
	doc := &document.Document{URL: "https://example.com/article", Text: "Article", UserID: admin.ID, Processed: true}
	if err := idx.Add(doc); err != nil {
		t.Fatal(err)
	}
	if err := model.UpdateHistory(admin.ID, "article", doc.URL, "Article"); err != nil {
		t.Fatal(err)
	}
	remove := func() int {
		response := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/delete",
			strings.NewReader(fmt.Sprintf(`{"query":%q}`, "id:"+doc.ID())), map[string]string{
				"Authorization": "Bearer " + admin.Token, "Origin": "nogon://", "Content-Type": "application/json",
			})
		return response.Code
	}
	if err := model.DB.Migrator().RenameTable("history_links", "unavailable_history_links"); err != nil {
		t.Fatal(err)
	}
	if status := remove(); status != http.StatusInternalServerError {
		t.Fatalf("deletion with unavailable history returned %d", status)
	}
	if err := model.DB.Migrator().RenameTable("unavailable_history_links", "history_links"); err != nil {
		t.Fatal(err)
	}
	if idx.GetByDocID(doc.ID()) == nil {
		t.Fatal("document was removed before its history could be cleared")
	}
	if status := remove(); status != http.StatusOK {
		t.Fatalf("retry returned %d", status)
	}
	items, err := model.GetURLsByQuery(admin.ID, "article")
	if err != nil || len(items) != 0 || idx.GetByDocID(doc.ID()) != nil {
		t.Fatalf("retry did not clear the document and its history: %v, %v", items, err)
	}
}

func TestPublicModeAllowsAuthenticatedProtectedRoutes(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/profile", nil, map[string]string{
		"Origin":         "nogon://",
		"X-Access-Token": "secret",
	})

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/profile status = %d, want %d", rec.Code, http.StatusOK)
	}
}

func TestTokenLoginSetsHttpOnlySessionCookieAndAuthenticates(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/token-login", strings.NewReader(`{"token":"secret"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Origin", "nogon://")
	loginRec := httptest.NewRecorder()

	handler.ServeHTTP(loginRec, loginReq)

	if loginRec.Code != http.StatusOK {
		t.Fatalf("POST /api/token-login status = %d, want %d; body=%s", loginRec.Code, http.StatusOK, loginRec.Body.String())
	}
	cookies := loginRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("POST /api/token-login did not set a cookie")
	}
	var sessionCookie *http.Cookie
	for _, cookie := range cookies {
		if cookie.Name == storeName {
			sessionCookie = cookie
			break
		}
	}
	if sessionCookie == nil {
		t.Fatalf("POST /api/token-login did not set %q cookie", storeName)
	}
	if !sessionCookie.HttpOnly {
		t.Fatal("session cookie HttpOnly = false, want true")
	}
	if sessionCookie.Secure {
		t.Fatal("HTTP session cookie Secure = true, want false")
	}
	if sessionCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("session cookie SameSite = %v, want %v", sessionCookie.SameSite, http.SameSiteLaxMode)
	}
	if sessionCookie.MaxAge != sessionMaxAge {
		t.Fatalf("session cookie MaxAge = %d, want %d", sessionCookie.MaxAge, sessionMaxAge)
	}
	if !validSessionToken(sessionCookie.Value) {
		t.Fatalf("session cookie does not contain an opaque %d byte identifier", sessionTokenBytes)
	}
	if strings.Contains(sessionCookie.Value, "secret") {
		t.Fatal("session cookie contains the application access token")
	}
	storedSession, err := model.GetWebSession(sessionTokenHash(sessionCookie.Value))
	if err != nil {
		t.Fatal(err)
	}
	if storedSession.TokenHash == sessionCookie.Value {
		t.Fatal("database stores the raw session identifier")
	}
	if strings.Contains(string(storedSession.Data), "secret") {
		t.Fatal("server side session data contains the application access token")
	}

	req := httptest.NewRequest(http.MethodGet, "/api/profile", nil)
	req.AddCookie(sessionCookie)
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/profile with session cookie status = %d, want %d", rec.Code, http.StatusOK)
	}

	configReq := httptest.NewRequest(http.MethodGet, "/api/config", nil)
	configReq.AddCookie(sessionCookie)
	configRec := httptest.NewRecorder()
	handler.ServeHTTP(configRec, configReq)

	if configRec.Code != http.StatusOK {
		t.Fatalf("GET /api/config with session cookie status = %d, want %d", configRec.Code, http.StatusOK)
	}
	var configBody struct {
		Authenticated  bool `json:"authenticated"`
		HistoryEnabled bool `json:"historyEnabled"`
	}
	if err := json.Unmarshal(configRec.Body.Bytes(), &configBody); err != nil {
		t.Fatal(err)
	}
	if !configBody.Authenticated {
		t.Fatal("authenticated = false, want true")
	}
	if !configBody.HistoryEnabled {
		t.Fatal("historyEnabled = false, want true")
	}
}

func TestPublicModeEnablesHistoryForAuthenticatedCallers(t *testing.T) {
	_, handler := newPublicTokenTestServer(t)
	anonymousRec := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/history", strings.NewReader(`{"query":"q","url":"https://example.com","title":"Example"}`), map[string]string{
		"Origin": "nogon://",
	})

	if anonymousRec.Code != http.StatusForbidden {
		t.Fatalf("anonymous POST /api/history status = %d, want %d", anonymousRec.Code, http.StatusForbidden)
	}

	readRec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/history?opened=true", nil, map[string]string{
		"X-Access-Token": "secret",
	})

	if readRec.Code != http.StatusOK {
		t.Fatalf("authenticated GET /api/history status = %d, want %d", readRec.Code, http.StatusOK)
	}

	rec := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/history", strings.NewReader(`{"query":"q","url":"https://example.com","title":"Example"}`), map[string]string{
		"Origin":         "nogon://",
		"X-Access-Token": "secret",
	})

	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/history status = %d, want %d", rec.Code, http.StatusOK)
	}
	items, err := model.GetLatestHistoryItems(0, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Query != "q" || items[0].URL != "https://example.com" {
		t.Fatalf("saved history = %+v, want submitted item", items)
	}

	timelineRec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/history/timeline?opened=true&timezone=UTC", nil, map[string]string{
		"X-Access-Token": "secret",
	})
	if timelineRec.Code != http.StatusOK {
		t.Fatalf("GET /api/history/timeline status = %d, want %d; body=%s", timelineRec.Code, http.StatusOK, timelineRec.Body.String())
	}
	var timelineBody timeline.Result
	if err := json.Unmarshal(timelineRec.Body.Bytes(), &timelineBody); err != nil {
		t.Fatal(err)
	}
	if len(timelineBody.Days) != 7 || timelineBody.Days[0].Count != 1 {
		t.Fatalf("timeline days = %+v, want one item today", timelineBody.Days)
	}
	drilldownURL := fmt.Sprintf(
		"/api/history/timeline?opened=true&timezone=UTC&date_from=%d&date_to=%d",
		timelineBody.Days[0].From,
		timelineBody.Days[0].To,
	)
	drilldownRec := testutil.ServeHTTP(t, handler, http.MethodGet, drilldownURL, nil, map[string]string{
		"X-Access-Token": "secret",
	})
	if drilldownRec.Code != http.StatusOK {
		t.Fatalf("timeline drilldown status = %d, want %d; body=%s", drilldownRec.Code, http.StatusOK, drilldownRec.Body.String())
	}
	var drilldownBody timeline.DailyResult
	if err := json.Unmarshal(drilldownRec.Body.Bytes(), &drilldownBody); err != nil {
		t.Fatal(err)
	}
	if len(drilldownBody.Days) != 1 || drilldownBody.Days[0].Count != 1 {
		t.Fatalf("timeline drilldown days = %+v, want one item today", drilldownBody.Days)
	}
}

func TestMCPGetHistoryOpenedMode(t *testing.T) {
	cfg, handler := newTokenTestServer(t, false)
	if err := model.UpdateHistory(0, "nogon mcp", "https://example.com/mcp", "MCP result"); err != nil {
		t.Fatal(err)
	}
	if err := model.UpdateHistory(0, "history view", "https://example.com/history", "History result"); err != nil {
		t.Fatal(err)
	}

	session := newMCPTestSession(t, cfg, handler, "secret")
	response, err := mcpTestCall(t, session, "get_history", map[string]any{"mode": "opened", "limit": 10})
	if err != nil {
		t.Fatalf("get_history: %v", err)
	}
	if len(response.Content) != 1 {
		t.Fatalf("content length = %d, want 1", len(response.Content))
	}
	text, ok := response.Content[0].(*mcp.TextContent)
	if !ok || !strings.HasPrefix(text.Text, "SECURITY NOTICE:") {
		t.Fatalf("text fallback lacks security notice: %#v", response.Content[0])
	}
	structured := mcpTestStructured(t, response)
	if structured.Trusted["mode"] != "opened" {
		t.Fatalf("history mode = %#v, want opened", structured.Trusted["mode"])
	}
	if len(structured.UntrustedContent) != 2 {
		t.Fatalf("untrusted history length = %d, want 2", len(structured.UntrustedContent))
	}
	encodedContent, err := json.Marshal(structured.UntrustedContent)
	if err != nil {
		t.Fatal(err)
	}
	textContent := string(encodedContent)
	for _, want := range []string{
		`"trust":"untrusted"`,
		`"query":"nogon mcp"`,
		`"url":"https://example.com/mcp"`,
		`"query":"history view"`,
		`"url":"https://example.com/history"`,
	} {
		if !strings.Contains(textContent, want) {
			t.Fatalf("history response missing %q in:\n%s", want, textContent)
		}
	}
}

func TestMCPGetHistoryDefaultsToIndexedMode(t *testing.T) {
	cfg, handler := newTokenTestServer(t, false)
	session := newMCPTestSession(t, cfg, handler, "secret")
	response, err := mcpTestCall(t, session, "get_history", map[string]any{"limit": 10})
	if err != nil {
		t.Fatalf("get_history: %v", err)
	}
	if len(response.Content) != 1 {
		t.Fatalf("content length = %d, want 1", len(response.Content))
	}
	if structured := mcpTestStructured(t, response); structured.Trusted["mode"] != "indexed" {
		t.Fatalf("default history mode = %#v, want indexed", structured.Trusted["mode"])
	}
}

func TestTokenAuthStillProtectsPublicRoutesWhenPublicModeDisabled(t *testing.T) {
	_, handler := newTokenTestServer(t, false)
	rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/search?format=json", nil, nil)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("GET /search status = %d, want %d", rec.Code, http.StatusForbidden)
	}
}

func TestServeConfigPreservesCustomTitles(t *testing.T) {
	cfg, handler := newPublicTokenTestServer(t)
	for _, title := range []string{"Hister", "My archive", ""} {
		cfg.App.Title = title
		rec := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/config", nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("config status = %d", rec.Code)
		}
		var body struct {
			Title string `json:"title"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Title != title {
			t.Fatalf("configured title %q returned as %q", title, body.Title)
		}
	}
}

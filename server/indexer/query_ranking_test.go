package indexer

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/blevesearch/bleve/v2"

	"github.com/asciimoo/nogon/server/document"
	"github.com/asciimoo/nogon/server/indexer/querybuilder"
	"github.com/asciimoo/nogon/server/testutil"
)

func TestRankingPreservesSearchAndDeleteConstraints(t *testing.T) {
	for _, test := range []struct {
		name        string
		query       string
		matching    string
		nonmatching string
	}{
		{
			name:        "phrase",
			query:       `"privacy policy" guide`,
			matching:    "privacy policy guide",
			nonmatching: "privacy complete policy guide",
		},
		{
			name:        "grouped filters",
			query:       "needle (site:example.com|site:example.org)",
			matching:    "needle",
			nonmatching: "needle site:example.com site:example.org",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			idx := newTestIndexer(t, testutil.Config(t))
			defer idx.Close()
			docs := []*document.Document{
				{URL: "https://example.com/own", Domain: "example.com", Title: test.matching, UserID: 1},
				{URL: "https://other.test/own", Domain: "other.test", Title: test.nonmatching, UserID: 1},
				{URL: "https://example.com/private", Domain: "example.com", Title: test.matching, UserID: 2},
				{URL: "https://example.com/global", Domain: "example.com", Title: test.matching},
			}
			for _, doc := range docs {
				doc.Processed = true
				if err := idx.Add(doc); err != nil {
					t.Fatal(err)
				}
			}
			assertFilterURLs(t, idx, &Query{Text: test.query, UserID: 1}, []string{docs[0].URL, docs[3].URL})
			count, err := idx.DeleteByQuery(test.query, new(uint(1)), nil)
			if err != nil || count != 1 {
				t.Fatalf("DeleteByQuery(%q) = %d, %v; want 1, nil", test.query, count, err)
			}
			assertFilterURLs(t, idx, &Query{Text: "*"}, []string{docs[1].URL, docs[2].URL, docs[3].URL})
		})
	}
}

func TestSearchRequiresEvidenceForStopwords(t *testing.T) {
	idx := newTestIndexer(t, testutil.Config(t))
	defer idx.Close()
	docs := []document.Document{
		{URL: "https://example.org/1", Title: "Slay the Spire"},
		{URL: "https://example.org/2", Title: "Slay a Spire", Text: "Another theme"},
		{URL: "https://example.org/3", Title: "Slay", Text: "At THE, spire."},
		{URL: "https://example.org/4", Title: "The spire"},
		{URL: "https://en.wikipedia.org/wiki/Slay_the_Spire", Title: "Game"},
	}
	for i := range docs {
		docs[i].Language = "en"
		docs[i].Processed = true
		if err := idx.Add(&docs[i]); err != nil {
			t.Fatal(err)
		}
	}
	assertFilterURLs(t, idx, &Query{Text: "slay the spire"}, []string{docs[0].URL, docs[2].URL, docs[4].URL})
	assertFilterURLs(t, idx, &Query{Text: "the"}, []string{docs[4].URL})
}

func TestStopwordPhraseAndBooleanSearch(t *testing.T) {
	idx := newTestIndexer(t, testutil.Config(t))
	defer idx.Close()
	docs := []document.Document{
		{URL: "https://example.org/1", Title: "Slay THE, spire", Text: "Running for the hills", UserID: 1},
		{URL: "https://example.org/2", Title: "Slay a spire", Text: "Running for a hill", UserID: 1},
		{URL: "https://example.org/3", Title: "The slay", Text: "Spire in the valley", UserID: 1},
		{URL: "https://example.org/4", Title: "Slay the's spire", Text: "Gather themes", UserID: 1},
		{URL: "https://example.org/5", Title: "Slay the spire", UserID: 2},
		{URL: "https://example.org/6", Title: "Spire", Text: "the the spire"},
	}
	for i := range docs {
		docs[i].Language = "en"
		docs[i].Processed = true
		if err := idx.Add(&docs[i]); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		q    string
		want []int
	}{
		{`"slay the spire"`, []int{0}},
		{`title:"the spire"`, []int{0}},
		{`text:"the spire"`, []int{5}},
		{`"the the spire"`, []int{5}},
		{`"for the"`, []int{0}},
		{`(slay the) spire`, []int{0, 2}},
		{`title:(spire the)`, []int{0}},
		{`spire -the`, []int{1, 3}},
		{`slay NOT "the spire"`, []int{1, 2, 3}},
		{`(title:"slay the spire" OR text:valley) -url:*/2`, []int{0, 2}},
		{`(the OR valley) AND spire`, []int{0, 2, 5}},
		{`has:title "slay the spire"`, []int{0}},
		{`slay the nonexistent`, nil},
		{`slay the in spire`, []int{2}},
		{`slay the of spire`, nil},
		{`slay the nonexistent -valley`, nil},
		{`slay the -title:missing`, []int{0, 2}},
		{`slay the -the`, nil},
		{`-(slay the) spire`, []int{1, 3, 5}},
		{`slay -"the the spire"`, []int{0, 1, 2, 3}},
		{`spire text:(valley OR "running for the hills")`, []int{0, 2}},
		{`the`, nil},
		{`the of`, nil},
		{`title:th* spire`, nil},
	} {
		t.Run(tc.q, func(t *testing.T) {
			var urls []string
			for _, n := range tc.want {
				urls = append(urls, docs[n].URL)
			}
			assertFilterURLs(t, idx, &Query{Text: tc.q, UserID: 1}, urls)
		})
	}
	const match = `"slay the spire"`
	result, err := idx.Search(&Query{Text: "slay the spire", UserID: 1, Limit: 1})
	if err != nil || result.Total != 2 || len(result.Documents) != 1 {
		t.Fatalf("paginated search = %+v, %v", result, err)
	}
	second, err := idx.Search(&Query{Text: "slay the spire", UserID: 1, Limit: 1, PageKey: result.PageKey})
	if err != nil || len(second.Documents) != 1 || second.Documents[0].URL == result.Documents[0].URL {
		t.Fatalf("second page = %+v, %v", second, err)
	}
	result, err = idx.Search(&Query{Text: match, UserID: 1, FacetsOnly: true, Facets: true})
	if err != nil || result.Total != 1 || result.Facets == nil || !slices.Equal(result.Facets.Terms["languages"].Terms, []TermCount{{Term: "en", Count: 1}}) {
		t.Fatalf("facet total = %+v, %v", result, err)
	}
	uid := uint(1)
	count, err := idx.CountByQuery("slay the spire", &uid)
	if err != nil || count != 2 {
		t.Fatalf("unquoted count = %d, %v", count, err)
	}
	count, err = idx.CountByQuery(match, &uid)
	if err != nil || count != 1 {
		t.Fatalf("count = %d, %v", count, err)
	}
	count, err = idx.DeleteByQuery(match, &uid, nil)
	if err != nil || count != 1 {
		t.Fatalf("deleted = %d, %v", count, err)
	}
	assertFilterURLs(t, idx, &Query{Text: "*"}, []string{docs[1].URL, docs[2].URL, docs[3].URL, docs[4].URL, docs[5].URL})
}

func TestStopwordsUseStoredLanguageMapping(t *testing.T) {
	for _, keep := range []bool{false, true} {
		t.Run(fmt.Sprintf("keep=%t", keep), func(t *testing.T) {
			cfg := testutil.Config(t)
			cfg.Indexer.KeepStopwords = keep
			idx := newTestIndexer(t, cfg)
			t.Cleanup(func() { idx.Close() })
			docs := []document.Document{
				{URL: "https://example.org/1", Title: "Luz MÁS fuerte", Language: "es"},
				{URL: "https://example.org/2", Title: "Luz jamás fuerte", Language: "es"},
				{URL: "https://example.org/3", Title: "Luz más fuerte", Language: document.UnknownLanguage},
				{URL: "https://example.org/4", Title: "Luz fuerte", Language: document.UnknownLanguage},
			}
			for i := range docs {
				docs[i].Processed = true
				if err := idx.Add(&docs[i]); err != nil {
					t.Fatal(err)
				}
			}
			idx.Close()
			cfg.Indexer.KeepStopwords = !keep
			idx = newTestIndexer(t, cfg)
			for _, q := range []string{"luz más fuerte", `"luz más fuerte"`, "title:(fuerte más)"} {
				assertFilterURLs(t, idx, &Query{Text: q}, []string{docs[0].URL, docs[2].URL})
			}
			want := []string{docs[2].URL}
			if keep {
				want = append(want, docs[0].URL)
			}
			assertFilterURLs(t, idx, &Query{Text: "más"}, want)
		})
	}
}

// BenchmarkStopwordSearch uses an on-disk English index. Every page contains
// "spire", 2% contain "slay", and half of each group contain "the".
func BenchmarkStopwordSearch(b *testing.B) {
	for _, count := range []int{5000, 50000} {
		for _, keep := range []bool{false, true} {
			b.Run(fmt.Sprintf("docs=%d/keep=%t", count, keep), func(b *testing.B) { benchmarkStopwordIndex(b, count, keep) })
		}
	}
}

func benchmarkStopwordIndex(b *testing.B, count int, keep bool) {
	idx, err := bleve.New(filepath.Join(b.TempDir(), "index"), createMapping("en", keep))
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = idx.Close() }()
	padding := strings.Repeat("Long winding passages contain mechanical traps. ", 42)
	batch := idx.NewBatch()
	for n := range count {
		title := "Explore"
		if n%100 < 2 {
			title = "Slay"
		}
		if n%2 == 0 {
			title += " the Spire"
		} else {
			title += " a Spire"
		}
		id := fmt.Sprint(n)
		body := padding
		if n%2 == 0 {
			body += " Beyond a river."
		} else {
			body += " Beyond one river."
		}
		if n%500 == 0 {
			body += " End of the trail."
		}
		if err := batch.Index(id, map[string]string{"url": "https://example.org/" + id, "title": title, "text": body}); err != nil {
			b.Fatal(err)
		}
		if batch.Size() == 250 {
			if err := idx.Batch(batch); err != nil {
				b.Fatal(err)
			}
			batch.Reset()
		}
	}
	for _, tc := range []struct {
		name, text string
		matches    int
	}{
		{"control", "slay spire", count / 50},
		{"selective", "slay the spire", count / 100},
		{"broad", "spire the", count / 2},
		{"phrase", `"slay the spire"`, count / 100},
		{"broad_phrase", `"the spire"`, count / 2},
		{"body_phrase", `text:"beyond a river"`, count / 2},
		{"only_stopwords", `"of the"`, count / 500},
	} {
		b.Run(tc.name, func(b *testing.B) {
			var total uint64
			b.ReportAllocs()
			for b.Loop() {
				q, err := querybuilder.BuildValidated(tc.text)
				if err != nil {
					b.Fatal(err)
				}
				req := bleve.NewSearchRequestOptions(q, 20, 0, false)
				req.Fields = []string{"url", "title", "text"}
				hits, err := idx.Search(req)
				if err != nil {
					b.Fatal(err)
				}
				total = hits.Total
			}
			if total != uint64(tc.matches) {
				b.Fatalf("got %d matches, want %d", total, tc.matches)
			}
			b.ReportMetric(float64(total), "hits/op")
		})
	}
}

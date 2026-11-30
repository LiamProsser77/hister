package querybuilder

import (
	"testing"

	"github.com/blevesearch/bleve/v2"
)

func TestConvenienceFiltersCannotBeSatisfiedByQueryText(t *testing.T) {
	for _, input := range []string{"needle site:example.com", "needle has:label"} {
		t.Run(input, func(t *testing.T) {
			mapping := bleve.NewIndexMapping()
			for _, name := range []string{"domain", "label"} {
				field := bleve.NewTextFieldMapping()
				field.Analyzer = "keyword"
				mapping.DefaultMapping.AddFieldMappingsAt(name, field)
			}
			idx, err := bleve.NewMemOnly(mapping)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := idx.Close(); err != nil {
					t.Errorf("Close index: %v", err)
				}
			})
			for id, doc := range map[string]map[string]string{
				"selected": {"title": "needle", "domain": "example.com", "label": "research"},
				"literal":  {"title": input, "domain": "other.test", "label": ""},
			} {
				if err := idx.Index(id, doc); err != nil {
					t.Fatal(err)
				}
			}
			q, err := BuildValidated(input)
			if err != nil {
				t.Fatal(err)
			}
			result, err := idx.Search(bleve.NewSearchRequest(q))
			if err != nil {
				t.Fatal(err)
			}
			if len(result.Hits) != 1 || result.Hits[0].ID != "selected" {
				t.Fatalf("Search(%q) = %v, want only selected document", input, result.Hits)
			}
		})
	}
}

func TestDocumentIDFilter(t *testing.T) {
	const shared = "https://example.org/Go_(language)"
	const personal = "7:" + shared
	const special = `7:file:///Notes/"Café"\draft*? (OR) | end`
	idx := newRankingTestIndex(t, map[string]map[string]string{
		shared:   {"title": "shared"},
		personal: {"title": "personal"},
		special:  {"title": "draft"},
		"decoy":  {"title": special, "text": "needle id:" + personal},
	})
	for _, tc := range []struct {
		input string
		want  []string
	}{
		{"id:" + personal, []string{personal}},
		{`id:"7:file:///Notes/\"Café\"\\draft*? (OR) | end"`, []string{special}},
		{"id:" + shared + " OR id:" + personal, []string{personal, shared}},
		{"id:https://example.org/go_(language)", nil},
		{"id:*", nil},
		{`needle id:"` + personal + `"`, nil},
	} {
		t.Run(tc.input, func(t *testing.T) { assertGroupMatches(t, idx, tc.input, tc.want) })
	}
	for _, input := range []string{"id:" + personal, "needle AND (id:" + personal + " OR id:" + shared + ")"} {
		if got := RemoveStandaloneWildcards(input); got != "" {
			t.Errorf("exact ID query %q produced semantic search input %q", input, got)
		}
	}
}

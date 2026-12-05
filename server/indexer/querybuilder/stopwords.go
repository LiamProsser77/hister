package querybuilder

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/blevesearch/bleve/v2/analysis"
	"github.com/blevesearch/bleve/v2/analysis/token/stop"
	"github.com/blevesearch/bleve/v2/analysis/tokenizer/unicode"
	"github.com/blevesearch/bleve/v2/mapping"
	"github.com/blevesearch/bleve/v2/search"
	"github.com/blevesearch/bleve/v2/search/query"
	index "github.com/blevesearch/bleve_index_api"
)

// A Bleve alias shares its query between indexes. Resolve stopwords against
// each reader's stored mapping, keeping the parsed expression immutable.
type languageQuery struct {
	query.Query
	root *expression
	now  time.Time
}

func (q *languageQuery) MarshalJSON() ([]byte, error) { return json.Marshal(q.Query) }

func (q *languageQuery) Searcher(ctx context.Context, reader index.IndexReader, m mapping.IndexMapping, opts search.SearcherOptions) (search.Searcher, error) {
	candidate := q.Query
	// Nogon maps title and text with the same language analyzer.
	if analyzer, ok := m.AnalyzerNamed(m.AnalyzerNameForPath("text")).(*analysis.DefaultAnalyzer); ok {
		for i, filter := range analyzer.TokenFilters {
			if stops, ok := filter.(*stop.StopTokensFilter); ok {
				beforeStop := *analyzer
				beforeStop.TokenFilters = analyzer.TokenFilters[:i]
				plan := stopwordPlan{beforeStop: beforeStop, stops: stops}
				if err := plan.collect(q.root, ""); err != nil {
					return nil, err
				}
				if plan.anchored && len(plan.checks) > 0 {
					candidate = rankedExpression(q.root, q.now, plan.checks)
				}
				break
			}
		}
	}
	return candidate.Searcher(ctx, reader, m, opts)
}

type stopwordPlan struct {
	beforeStop analysis.DefaultAnalyzer
	stops      *stop.StopTokensFilter
	checks     map[*expression]storedTextCheck
	anchored   bool
}

// An index with only unquoted stopwords in the query retains its indexed URL
// and domain matches. A quoted phrase explicitly requests positional evidence.
func (p *stopwordPlan) collect(e *expression, field string) error {
	switch e.kind {
	case expressionField:
		return p.collect(e.children[0], e.value)
	case expressionAnd, expressionOr, expressionNot:
		for _, child := range e.children {
			if err := p.collect(child, field); err != nil {
				return err
			}
		}
		return nil
	case expressionTerm, expressionPhrase:
		if field == "" || field == "text" || field == "title" {
			return p.addText(e, field)
		}
	}
	p.anchored = true
	return nil
}

func (p *stopwordPlan) addText(e *expression, field string) error {
	phrase := e.kind == expressionPhrase
	if !phrase && strings.ContainsAny(e.value, "*?") {
		p.anchored = true
		return nil
	}
	words := p.beforeStop.Analyze([]byte(e.value))
	// The filter compacts its input slice in place.
	before := len(words)
	retained := len(p.stops.Filter(words))
	if retained == before || (!phrase && retained > 0) {
		p.anchored = true
		return nil
	}
	// Compare original words. Stemming and possessive filters can otherwise
	// manufacture evidence for a word that was absent from the source.
	lowerValue := strings.ToLower(e.value)
	literal := p.beforeStop.Tokenizer.Tokenize([]byte(lowerValue))
	if len(literal) == 0 {
		p.anchored = true
		return nil
	}
	check := storedTextCheck{
		field: field, words: literal, tokenizer: p.beforeStop.Tokenizer,
		hasIndexedWords: retained > 0,
	}
	if !phrase && field == "" {
		// URL wildcard matching folds case. Domain wildcards match the
		// lowercased query against the original domain.
		address, err := regexp.Compile("(?i)" + regexp.QuoteMeta(e.value))
		if err != nil {
			return err
		}
		check.urlSubstring = address
		check.domainSubstring = []byte(lowerValue)
	}
	if p.checks == nil {
		p.checks = make(map[*expression]storedTextCheck)
	}
	p.checks[e] = check
	p.anchored = p.anchored || phrase
	return nil
}

type storedTextCheck struct {
	field           string
	words           analysis.TokenStream
	tokenizer       analysis.Tokenizer
	urlSubstring    *regexp.Regexp
	domainSubstring []byte
	hasIndexedWords bool
	negative        bool
}

type storedTextQuery struct {
	candidate query.Query
	checks    []storedTextCheck
	leaf      bool
}

func (q *storedTextQuery) Searcher(ctx context.Context, reader index.IndexReader, m mapping.IndexMapping, options search.SearcherOptions) (search.Searcher, error) {
	candidate := q.candidate
	if candidate == nil {
		candidate = query.NewMatchAllQuery()
	}
	filter := query.NewCustomFilterQueryWithFilter(candidate, func(ctx context.Context, hit *search.DocumentMatch) (bool, error) {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		doc, err := reader.Document(hit.ID)
		if err != nil || doc == nil {
			return false, err
		}
		var title, body storedTextField
		var url, domain []byte
		doc.VisitFields(func(f index.Field) {
			switch f.Name() {
			case "title":
				title.raw = f.Value()
			case "text":
				body.raw = f.Value()
			case "url":
				url = f.Value()
			case "domain":
				domain = f.Value()
			}
		})
		for _, check := range q.checks {
			var found bool
			switch check.field {
			case "title":
				found = title.matches(check)
			case "text":
				found = body.matches(check)
			default:
				found = title.matches(check) || check.matchesAddress(url, domain) || body.matches(check)
			}
			if found == check.negative {
				return false, nil
			}
		}
		return true, nil
	}, nil, nil)
	return filter.Searcher(ctx, reader, m, options)
}

func (c storedTextCheck) matchesAddress(url, domain []byte) bool {
	return c.urlSubstring != nil && (c.urlSubstring.Match(url) || bytes.Contains(domain, c.domainSubstring))
}

type storedTextField struct {
	raw, lower []byte
}

func (f *storedTextField) matches(c storedTextCheck) bool {
	if len(f.raw) == 0 {
		return false
	}
	if f.lower == nil {
		f.lower = bytes.ToLower(f.raw)
	}
	value := f.lower
	if _, ok := c.tokenizer.(*unicode.UnicodeTokenizer); ok {
		// Unicode token terms are slices of the input. No match can start
		// before the first occurrence of its first word. Start tokenization
		// at a preceding space to preserve word boundaries (including
		// apostrophes, combining marks, and embedded occurrences).
		first := bytes.Index(value, c.words[0].Term)
		if first < 0 {
			return false
		}
		start := bytes.LastIndexByte(value[:first], ' ') + 1
		value = value[start:]
	}
	tokens := c.tokenizer.Tokenize(value)
	for i := 0; i+len(c.words) <= len(tokens); i++ {
		if slices.EqualFunc(tokens[i:i+len(c.words)], c.words, func(a, b *analysis.Token) bool { return bytes.Equal(a.Term, b.Term) }) {
			return true
		}
	}
	return false
}

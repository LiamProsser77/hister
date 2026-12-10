package logging

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/asciimoo/nogon/config"
)

func testManager(t *testing.T, stderr io.Writer) *Manager {
	t.Helper()
	level := zerolog.GlobalLevel()
	m := New(stderr)
	t.Cleanup(func() {
		if err := m.Close(); err != nil {
			t.Error(err)
		}
		zerolog.SetGlobalLevel(level)
	})
	return m
}

func applyLogging(t *testing.T, m *Manager, c config.App) {
	t.Helper()
	change, err := m.Prepare(c)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := change.Close(); err != nil {
			t.Error(err)
		}
	}()
	if err := change.Apply(); err != nil {
		t.Fatal(err)
	}
}

func TestClearLogFileReturnsToStderr(t *testing.T) {
	var stderr bytes.Buffer
	m := testManager(t, &stderr)
	logger := zerolog.New(m)
	path := filepath.Join(t.TempDir(), "nogon.log")
	applyLogging(t, m, config.App{LogFile: path, LogFormat: "json", LogLevel: "info"})
	logger.Info().Msg("file-message")
	applyLogging(t, m, config.App{LogFormat: "text", LogLevel: "info"})
	logger.Info().Msg("stderr-message")
	if got := stderr.String(); !strings.Contains(got, "stderr-message") || strings.Contains(got, "file-message") || strings.Contains(got, "\x1b[") {
		t.Fatalf("unexpected stderr output: %q", got)
	}
	raw, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(raw), "file-message") || strings.Contains(string(raw), "stderr-message") {
		t.Fatalf("unexpected file output: %s (%v)", raw, err)
	}
}

type blockedOutput struct{ entered, release chan struct{} }

func (w *blockedOutput) Write(p []byte) (int, error) {
	close(w.entered)
	<-w.release
	return len(p), nil
}

func TestApplyWaitsForActiveWrite(t *testing.T) {
	dir := t.TempDir()
	output := &blockedOutput{make(chan struct{}), make(chan struct{})}
	m := testManager(t, output)
	applyLogging(t, m, config.App{LogFormat: "json", LogLevel: "info"})
	written := make(chan struct{})
	go func() {
		defer close(written)
		logger := zerolog.New(m)
		logger.Info().Msg("pending")
	}()
	<-output.entered
	change, err := m.Prepare(config.App{LogFile: filepath.Join(dir, "next.log"), LogFormat: "json", LogLevel: "info"})
	if err != nil {
		close(output.release)
		t.Fatal(err)
	}
	defer func() {
		if err := change.Close(); err != nil {
			t.Error(err)
		}
	}()
	applied := make(chan error, 1)
	go func() { applied <- change.Apply() }()
	select {
	case err := <-applied:
		close(output.release)
		t.Fatalf("logging changed before active write finished: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
	close(output.release)
	<-written
	if err := <-applied; err != nil {
		t.Fatal(err)
	}
}

func TestConcurrentLoggingSurvivesOutputChanges(t *testing.T) {
	dir := t.TempDir()
	m := testManager(t, io.Discard)
	paths := []string{filepath.Join(dir, "one.log"), filepath.Join(dir, "two.log")}
	applyLogging(t, m, config.App{LogFile: paths[0], LogFormat: "json", LogLevel: "info"})
	logger := zerolog.New(m)
	derived := logger.With().Str("source", "derived").Logger()
	var writers sync.WaitGroup
	for worker := range 4 {
		writers.Go(func() {
			for n := range 100 {
				derived.Info().Msg(fmt.Sprintf("%d:%d", worker, n))
			}
		})
	}
	for n := range 20 {
		applyLogging(t, m, config.App{LogFile: paths[n%2], LogFormat: "json", LogLevel: "info"})
	}
	writers.Wait()
	seen := make(map[string]bool)
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for line := range strings.SplitSeq(strings.TrimSpace(string(raw)), "\n") {
			if line == "" {
				continue
			}
			var event struct{ Message, Source string }
			if err := json.Unmarshal([]byte(line), &event); err != nil || event.Source != "derived" || seen[event.Message] {
				t.Fatalf("corrupt or duplicate log record %q: %v", line, err)
			}
			seen[event.Message] = true
		}
	}
	if len(seen) != 400 {
		t.Fatalf("received %d records, want 400", len(seen))
	}
}

func TestDiscardedChangeRetainsOutputAndLevel(t *testing.T) {
	var stderr bytes.Buffer
	m := testManager(t, &stderr)
	applyLogging(t, m, config.App{LogFormat: "json", LogLevel: "info"})
	path := filepath.Join(t.TempDir(), "unused.log")
	change, err := m.Prepare(config.App{LogFile: path, LogFormat: "text", LogLevel: "error"})
	if err != nil {
		t.Fatal(err)
	}
	if err := change.Close(); err != nil {
		t.Fatal(err)
	}
	logger := zerolog.New(m)
	logger.Info().Msg("retained")
	if got := stderr.String(); !strings.Contains(got, `"message":"retained"`) {
		t.Fatalf("preparing or discarding changed active logging: %s", got)
	}
	if raw, err := os.ReadFile(path); err != nil || len(raw) != 0 {
		t.Fatalf("discarded output received logs: %s (%v)", raw, err)
	}
}

func TestURLRedaction(t *testing.T) {
	m := New(&bytes.Buffer{})
	t.Cleanup(func() {
		applyLogging(t, m, config.App{LogFormat: "text", LogLevel: "info", LogFullURLs: false})
	})

	applyLogging(t, m, config.App{LogFormat: "text", LogLevel: "info", LogFullURLs: false})
	cases := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"https://example.com/pay?session=abc&secret=XYZ", "https://example.com/pay"},
		{"https://example.com/path#frag", "https://example.com/path"},
		{"https://example.com/path?a=1#frag", "https://example.com/path"},
		{"https://reader:p%40ss@example.com:8443/a%2Fb?sig=test#frag", "https://example.com:8443/a%2Fb"},
		{"//reader@example.com/path@work", "//example.com/path@work"},
		{"https://reader:password@example.com/%zz?sig=test", "[invalid URL]"},
		{"/api/search?q=secret", "/api/search"},
		{"://bad-url?secret=1", "://bad-url"},
	}
	for _, tc := range cases {
		if got := URL(tc.in); got != tc.want {
			t.Errorf("URL(%q) with LogFullURLs=false = %q, want %q", tc.in, got, tc.want)
		}
	}

	applyLogging(t, m, config.App{LogFormat: "text", LogLevel: "info", LogFullURLs: true})
	raw := "https://example.com/pay?session=abc&secret=XYZ#frag"
	if got := URL(raw); got != raw {
		t.Errorf("URL(%q) with LogFullURLs=true = %q, want %q", raw, got, raw)
	}
	if got := URL("https://reader:password@example.com/pay?session=abc&secret=XYZ#frag"); got != raw {
		t.Errorf("full URL logs should omit user information, got %q", got)
	}
}

func TestURLsInLoggedErrors(t *testing.T) {
	var out bytes.Buffer
	m := testManager(t, &out)
	logger := zerolog.New(m)
	t.Cleanup(func() { applyLogging(t, m, config.App{LogLevel: "info"}) })
	for _, tc := range []struct {
		target string
		full   bool
		want   string
	}{
		{"https://reader:password@example.org/article?signature=test#fragment", false, `fetch failed: Get "https://example.org/article": connection closed`},
		{"https://reader:password@example.org/article?signature=test#fragment", true, `fetch failed: Get "https://example.org/article?signature=test#fragment": connection closed`},
		{"/callback?code=test", false, `fetch failed: Get "/callback": connection closed`},
	} {
		applyLogging(t, m, config.App{LogLevel: "info", LogFormat: "json", LogFullURLs: tc.full})
		out.Reset()
		err := fmt.Errorf("fetch failed: %w", &url.Error{Op: "Get", URL: tc.target, Err: errors.New("connection closed")})
		logger.Warn().Err(err).Msg("request failed")
		var record struct{ Error string }
		if e := json.Unmarshal(out.Bytes(), &record); e != nil {
			t.Fatal(e)
		}
		if record.Error != tc.want {
			t.Errorf("log_full_urls=%t: got %q, want %q", tc.full, record.Error, tc.want)
		}
	}
}

func TestURLsInDiagnosticText(t *testing.T) {
	const message = `update 7:https://example.org/a?signature=test from "https://reader:password@example.org/b#fragment" failed`
	const want = `update 7:https://example.org/a from "https://example.org/b" failed`
	if got := URLsInText(message); got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

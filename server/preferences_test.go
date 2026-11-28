// SPDX-License-Identifier: AGPL-3.0-or-later

package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/asciimoo/nogon/server/testutil"
)

type preferenceResponse struct {
	UserID    uint                       `json:"user_id"`
	Revision  string                     `json:"revision"`
	Overrides map[string]json.RawMessage `json:"overrides"`
}

func readPreferenceResponse(t *testing.T, rec *httptest.ResponseRecorder) preferenceResponse {
	t.Helper()
	var state preferenceResponse
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("preference response: status %d, headers %v", rec.Code, rec.Header())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil || state.UserID == 0 || state.Revision == "" || state.Overrides == nil {
		t.Fatalf("invalid snapshot %s: %v", rec.Body, err)
	}
	return state
}

func getPreferences(t *testing.T, handler http.Handler, headers map[string]string) preferenceResponse {
	t.Helper()
	return readPreferenceResponse(t, testutil.ServeHTTP(t, handler, http.MethodGet, "/api/preferences", nil, headers))
}

func patchPreferences(t *testing.T, handler http.Handler, headers map[string]string, revision, changes string) *httptest.ResponseRecorder {
	t.Helper()
	body := fmt.Sprintf(`{"revision":%q,"changes":%s}`, revision, changes)
	return testutil.ServeHTTP(t, handler, http.MethodPatch, "/api/preferences", strings.NewReader(body), headers)
}

func TestCurrentAccountPreferences(t *testing.T) {
	_, handler, _, _ := newUserDeletionTestServer(t)
	alice := testutil.CreateUser(t, "alice")
	headers := map[string]string{"Authorization": "Bearer " + alice.Token}
	initial := getPreferences(t, handler, headers)
	if initial.UserID != alice.ID || len(initial.Overrides) != 0 {
		t.Fatalf("new account preferences = %+v", initial)
	}
	updated := readPreferenceResponse(t, patchPreferences(t, handler, headers, initial.Revision, `{"showSuggestions":false}`))
	if updated.UserID != alice.ID || updated.Revision == initial.Revision || string(updated.Overrides["showSuggestions"]) != "false" {
		t.Fatalf("saved preferences = %+v", updated)
	}
	stale := patchPreferences(t, handler, headers, initial.Revision, `{"showSuggestions":true}`)
	if stale.Code != http.StatusConflict || stale.Header().Get("Cache-Control") != "no-store" || !reflect.DeepEqual(getPreferences(t, handler, headers), updated) {
		t.Fatalf("stale write: %d %s", stale.Code, stale.Body)
	}
	reset := readPreferenceResponse(t, patchPreferences(t, handler, headers, updated.Revision, `{"showSuggestions":null}`))
	if len(reset.Overrides) != 0 || reset.Revision == updated.Revision || !reflect.DeepEqual(getPreferences(t, handler, headers), reset) {
		t.Fatalf("reset preferences = %+v", reset)
	}
}

func TestPreferenceRevisionBelongsToCurrentAccount(t *testing.T) {
	_, handler, _, admin := newUserDeletionTestServer(t)
	alice := testutil.CreateUser(t, "alice")
	aliceHeaders := map[string]string{"X-Access-Token": alice.Token}
	adminHeaders := map[string]string{"X-Access-Token": admin.Token, "X-Nogon-Target-User-ID": fmt.Sprint(alice.ID)}
	first := getPreferences(t, handler, aliceHeaders)
	other := getPreferences(t, handler, adminHeaders)
	if other.UserID != admin.ID || first.Revision == other.Revision {
		t.Fatalf("accounts received incompatible identities or shared a revision: %+v, %+v", first, other)
	}
	res := patchPreferences(t, handler, adminHeaders, first.Revision, `{"showSuggestions":true}`)
	if res.Code != http.StatusConflict || !reflect.DeepEqual(getPreferences(t, handler, adminHeaders), other) || !reflect.DeepEqual(getPreferences(t, handler, aliceHeaders), first) {
		t.Fatalf("write using another account's revision: %d %s", res.Code, res.Body)
	}
}

func TestPreferenceContract(t *testing.T) {
	var contract struct {
		Keys     []string
		Examples []struct {
			Key   string
			Value json.RawMessage
			Valid bool
		}
	}
	raw, err := os.ReadFile("testdata/preference_changes.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	_, handler, _, admin := newUserDeletionTestServer(t)
	headers := map[string]string{"X-Access-Token": admin.Token}
	docs := testutil.ServeHTTP(t, handler, http.MethodGet, "/api", nil, headers)
	var endpoints []struct {
		Path, Method string
		Schema       []JSONSchemaField `json:"json_schema"`
	}
	if err := json.Unmarshal(docs.Body.Bytes(), &endpoints); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, endpoint := range endpoints {
		if endpoint.Path == "/api/preferences" && endpoint.Method == http.MethodPatch {
			for _, field := range endpoint.Schema {
				if field.Name == "changes" {
					for _, child := range field.Fields {
						keys = append(keys, child.Name)
					}
				}
			}
		}
	}
	slices.Sort(keys)
	if !slices.Equal(keys, contract.Keys) {
		t.Errorf("documented preference keys %v, want %v", keys, contract.Keys)
	}
	for _, ex := range contract.Examples {
		before := getPreferences(t, handler, headers)
		changes := fmt.Sprintf(`{%q:%s}`, ex.Key, ex.Value)
		res := patchPreferences(t, handler, headers, before.Revision, changes)
		if ex.Valid {
			updated := readPreferenceResponse(t, res)
			want := string(ex.Value)
			if want == "null" {
				want = ""
			}
			if got := string(updated.Overrides[ex.Key]); got != want {
				t.Errorf("after %s: %q, want %q", changes, got, want)
			}
			continue
		}
		var failure struct{ Field string }
		if res.Code != http.StatusBadRequest || json.Unmarshal(res.Body.Bytes(), &failure) != nil || failure.Field != ex.Key {
			t.Errorf("invalid %s: got %d %s", changes, res.Code, res.Body)
		}
		if !reflect.DeepEqual(getPreferences(t, handler, headers), before) {
			t.Errorf("invalid %s changed preferences", changes)
		}
	}
}

func TestPreferencePatchRequestValidation(t *testing.T) {
	_, handler, _, admin := newUserDeletionTestServer(t)
	headers := map[string]string{"X-Access-Token": admin.Token}
	before := getPreferences(t, handler, headers)
	prefix := fmt.Sprintf(`{"revision":%q,"changes":`, before.Revision)
	for _, body := range []string{
		`{}`, `{"changes":{}}`, `{"revision":null,"changes":{}}`,
		prefix + `null}`, prefix + `[]}`, prefix + `{"showSuggestions":false`,
		prefix + `{"showSuggestions":false,"unknown":null}}`,
		prefix + `{"showSuggestions":false,"theme":"automatic"}}`,
		prefix + `{"showSuggestions":true,"showSuggestions":false}}`,
		prefix + `{"showSuggestions":true},"changes":{}}`,
		prefix + `{},"revision":"another"}`, prefix + `{},"user_id":1}`,
		prefix + `{}} {}`,
	} {
		res := testutil.ServeHTTP(t, handler, http.MethodPatch, "/api/preferences", strings.NewReader(body), headers)
		if res.Code != http.StatusBadRequest || res.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("invalid patch %s: %d %s", body, res.Code, res.Body)
		}
	}
	for _, method := range []string{http.MethodGet, http.MethodPatch} {
		res := testutil.ServeHTTP(t, handler, method, "/api/preferences?user_id=123", strings.NewReader(prefix+`{}}`), headers)
		if res.Code != http.StatusBadRequest {
			t.Errorf("%s with an account selector: %d", method, res.Code)
		}
	}
	// Include a complete edit before the padding to catch writes before EOF.
	large := prefix + `{"showSuggestions":true}}` + strings.Repeat(" ", int(maxRequestBodyBytes))
	for _, length := range []int64{int64(len(large)), -1} {
		req := httptest.NewRequest(http.MethodPatch, "/api/preferences", strings.NewReader(large))
		req.Header.Set("X-Access-Token", admin.Token)
		req.ContentLength = length
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != http.StatusRequestEntityTooLarge || res.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("oversized patch with length %d: %d", length, res.Code)
		}
	}
	if !reflect.DeepEqual(getPreferences(t, handler, headers), before) {
		t.Fatal("rejected patch changed the stored preferences")
	}
}

func TestPreferencesRequireNamedAccount(t *testing.T) {
	cfg, handler, idx, _ := newUserDeletionTestServer(t)
	checkDenied := func(t *testing.T, handler http.Handler, headers map[string]string) {
		t.Helper()
		for _, method := range []string{http.MethodGet, http.MethodPatch} {
			res := testutil.ServeHTTP(t, handler, method, "/api/preferences", strings.NewReader(`{}`), headers)
			if res.Code != http.StatusForbidden || res.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("%s preferences: %d %s", method, res.Code, res.Body)
			}
		}
	}
	t.Run("visitor on public multiuser instance", func(t *testing.T) { checkDenied(t, handler, nil) })
	cfg.App.UserHandling = false
	cfg.App.AccessToken = ""
	t.Run("installation without authentication", func(t *testing.T) {
		checkDenied(t, registerEndpoints(cfg, idx), map[string]string{"Sec-Fetch-Site": "same-origin"})
	})
	cfg.App.AccessToken = "secret"
	tokenServer := registerEndpoints(cfg, idx)
	t.Run("shared bearer token", func(t *testing.T) {
		checkDenied(t, tokenServer, map[string]string{"Authorization": "Bearer secret"})
	})
	t.Run("shared token session", func(t *testing.T) {
		cookie := tokenLoginCookie(t, tokenServer, nil)
		checkDenied(t, tokenServer, map[string]string{"Cookie": cookie.Name + "=" + cookie.Value, "Sec-Fetch-Site": "same-origin"})
	})
}

func TestPreferenceBrowserSessionAndCSRF(t *testing.T) {
	_, handler, _, _ := newUserDeletionTestServer(t)
	alice := testutil.CreateUser(t, "alice")
	login := testutil.ServeHTTP(t, handler, http.MethodPost, "/api/login", strings.NewReader(`{"username":"alice","password":"password123"}`), map[string]string{"Sec-Fetch-Site": "same-origin"})
	cookie := responseSessionCookie(t, login)
	headers := map[string]string{"Cookie": cookie.Name + "=" + cookie.Value, "Origin": "https://external.example", "Content-Type": "application/json"}
	before := getPreferences(t, handler, headers)
	if before.UserID != alice.ID {
		t.Fatalf("session preferences belong to user %d", before.UserID)
	}
	res := patchPreferences(t, handler, headers, before.Revision, `{"showSuggestions":true}`)
	if res.Code != http.StatusForbidden || res.Header().Get("Cache-Control") != "no-store" || !reflect.DeepEqual(getPreferences(t, handler, headers), before) {
		t.Fatalf("session write without CSRF token: %d %s", res.Code, res.Body)
	}
	config := testutil.ServeHTTP(t, handler, http.MethodGet, "/api/config", nil, headers)
	headers["X-CSRF-Token"] = config.Header().Get("X-CSRF-Token")
	saved := readPreferenceResponse(t, patchPreferences(t, handler, headers, before.Revision, `{"showSuggestions":true}`))
	if string(saved.Overrides["showSuggestions"]) != "true" || !reflect.DeepEqual(getPreferences(t, handler, map[string]string{"Authorization": "Bearer " + alice.Token}), saved) {
		t.Fatal("session and personal token did not share the saved override")
	}
}

func TestProxyAccountPreferences(t *testing.T) {
	handler, aliceID := newProxyAuthTestServer(t, "Remote-User")
	headers := map[string]string{"Remote-User": "alice", "Sec-Fetch-Site": "same-origin"}
	before := getPreferences(t, handler, headers)
	saved := readPreferenceResponse(t, patchPreferences(t, handler, headers, before.Revision, `{"showSuggestions":false}`))
	if saved.UserID != aliceID || string(saved.Overrides["showSuggestions"]) != "false" {
		t.Fatalf("proxy account preferences = %+v", saved)
	}
}

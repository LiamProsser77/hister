// SPDX-License-Identifier: AGPL-3.0-or-later

package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/asciimoo/nogon/config"
	"github.com/asciimoo/nogon/server/model"

	"github.com/rs/zerolog/log"
)

// These definitions supply both the PATCH schema and its allowlist.
var preferenceFields = []*JSONSchemaField{
	{Name: "showSuggestions", Type: "boolean", Description: "Show suggestions while typing a search."},
	{Name: "openResultsOnNewTab", Type: "boolean", Description: "Open search and history results in a new tab."},
	{Name: "expandSnippets", Type: "boolean", Description: "Expand search result snippets by default."},
	{Name: "useSemanticSearch", Type: "boolean", Description: "Include semantic matches when the instance supports them."},
	{Name: "similarityThreshold", Type: "number", ExclusiveMinimum: new(0.0), Maximum: new(1.0), Description: "Minimum similarity for semantic matches, greater than zero and at most one. Use null for the instance default."},
	{Name: "semanticWeight", Type: "number", Minimum: new(0.0), Maximum: new(1.0), Description: "Weight of semantic scores when ranking results, from zero to one."},
	{Name: "openSearchPanel", Type: "boolean", Description: "Open the desktop preview panel in Search by default."},
	{Name: "openHistoryPanel", Type: "boolean", Description: "Open the desktop preview panel in History by default."},
	{Name: "blockRemotePreviewImages", Type: "boolean", Description: "Ask before loading remote images in previews."},
	{Name: "expandDocumentDetails", Type: "boolean", Description: "Expand document details in previews."},
	{Name: "highlightCode", Type: "boolean", Description: "Highlight syntax in code previews."},
	{Name: "wrapCodeLines", Type: "boolean", Description: "Wrap long lines in code previews."},
	{Name: "showLineNumbers", Type: "boolean", Description: "Show line numbers in code previews."},
	{Name: "historyOpenedOnly", Type: "boolean", Description: "Show only opened results in History."},
	{Name: "confirmDeleteResult", Type: "boolean", Description: "Ask before deleting a single search result."},
	{Name: "theme", Type: "string", Enum: []string{"system", "light", "dark"}, Description: "Use the device theme (system), light, or dark."},
}

type preferenceChanges map[string]json.RawMessage

func validPreferenceValue(field *JSONSchemaField, raw json.RawMessage) bool {
	if string(raw) == "null" {
		return true
	}
	switch field.Type {
	case "boolean":
		return string(raw) == "true" || string(raw) == "false"
	case "number":
		var value float64
		return json.Unmarshal(raw, &value) == nil &&
			(field.Minimum == nil || value >= *field.Minimum) &&
			(field.ExclusiveMinimum == nil || value > *field.ExclusiveMinimum) &&
			(field.Maximum == nil || value <= *field.Maximum)
	case "string":
		var value string
		return json.Unmarshal(raw, &value) == nil && slices.Contains(field.Enum, value)
	}
	return false
}

func (changes *preferenceChanges) UnmarshalJSON(data []byte) error {
	values := make([]json.RawMessage, len(preferenceFields))
	fields := make(map[string]any, len(preferenceFields))
	for i, field := range preferenceFields {
		fields[field.Name] = &values[i]
	}
	if err := decodeJSONObject(bytes.NewReader(data), fields); err != nil {
		return err
	}
	result := make(preferenceChanges)
	for i, field := range preferenceFields {
		raw := values[i]
		if raw == nil {
			continue
		}
		if !validPreferenceValue(field, raw) {
			return config.FieldError{Path: field.Name, Code: "invalid_value", Message: "Expected " + field.Type + " or null."}
		}
		result[field.Name] = raw
	}
	*changes = result
	return nil
}

func readPreferencePatch(c *webContext) (string, preferenceChanges, bool) {
	var revision string
	var changes preferenceChanges
	err := decodeJSONObject(c.Request.Body, map[string]any{"revision": &revision, "changes": &changes})
	if err == nil && revision != "" && changes != nil {
		return revision, changes, true
	}
	if field, ok := errors.AsType[config.FieldError](err); ok {
		c.JSONStatus(http.StatusBadRequest, map[string]string{"field": field.Path, "code": field.Code, "error": field.Message})
	} else if !requestBodyTooLarge(c, err) {
		userAPIError(c, http.StatusBadRequest, "invalid_request", "Supply a preference revision and a changes object.")
	}
	return "", nil, false
}

func servePreferences(c *webContext) {
	if !c.Config.App.UserHandling || !c.Authenticated || c.UserID == 0 {
		serve403(c)
		return
	}
	if c.Request.URL.RawQuery != "" {
		userAPIError(c, http.StatusBadRequest, "invalid_request", "Personal preferences take no query parameters.")
		return
	}
	var prefs *model.UserPreferences
	var err error
	if c.Request.Method == http.MethodPatch {
		revision, changes, ok := readPreferencePatch(c)
		if !ok {
			return
		}
		_, value, _ := strings.Cut(revision, ".")
		version, parseErr := strconv.ParseUint(value, 10, 63)
		if parseErr != nil || revision != preferenceRevision(c.UserID, version) {
			err = model.ErrStalePreferenceRevision
		} else {
			prefs, err = model.PatchUserPreferences(c.UserID, version, changes)
		}
	} else {
		prefs, err = model.GetUserPreferences(c.UserID)
	}
	switch {
	case errors.Is(err, model.ErrStalePreferenceRevision):
		userAPIError(c, http.StatusConflict, "stale_revision", "Read the current account preferences before saving changes.")
		return
	case errors.Is(err, model.ErrUserNotFound):
		serve403(c)
		return
	case err != nil:
		log.Error().Err(err).Msg("failed to access personal preferences")
		serve500(c)
		return
	}
	c.JSON(map[string]any{
		"user_id":   c.UserID,
		"revision":  preferenceRevision(c.UserID, prefs.Revision),
		"overrides": prefs.Overrides,
	})
}

func preferenceRevision(userID uint, version uint64) string {
	return fmt.Sprintf("%d.%d", userID, version)
}

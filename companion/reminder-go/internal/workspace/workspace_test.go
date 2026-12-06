package workspace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func writeRegistry(t *testing.T, dir string, value registry) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "account-workspaces.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestFallbackWithoutRegistry(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "studynext.sqlite")
	local := filepath.Join(dir, "workspaces", "local.sqlite")
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: legacy}) {
		t.Fatalf("legacy resolution = %+v, %v", got, err)
	}
	if err := os.Mkdir(filepath.Dir(local), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(local, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: local}) {
		t.Fatalf("local resolution = %+v, %v", got, err)
	}
}

func TestPendingSwitchAndReadOnlySelection(t *testing.T) {
	dir := t.TempDir()
	active := workspaceRecord{ID: "active", AccountID: "a", PlatformUID: "1234", Path: "a.sqlite", Status: "active"}
	target := workspaceRecord{ID: "target", AccountID: "b", PlatformUID: "4321", Path: "b.sqlite", Status: "active"}
	saved := registry{Version: 1, ActiveID: active.ID, Workspaces: []workspaceRecord{active, target}}
	writeRegistry(t, dir, saved)
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: filepath.Join(dir, "a.sqlite")}) {
		t.Fatalf("active resolution = %+v, %v", got, err)
	}

	saved.Pending = &pendingSwitch{WorkspaceID: target.ID, AccountID: target.AccountID, PlatformUID: target.PlatformUID}
	writeRegistry(t, dir, saved)
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: filepath.Join(dir, "b.sqlite")}) {
		t.Fatalf("pending resolution = %+v, %v", got, err)
	}
	saved.Pending.PlatformUID = active.PlatformUID
	writeRegistry(t, dir, saved)
	if _, err := Resolve(dir); err == nil {
		t.Fatal("accepted a pending switch with a mismatched platform UID")
	}

	saved.Pending = nil
	saved.Workspaces[0].Status = "readonly"
	writeRegistry(t, dir, saved)
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: filepath.Join(dir, "a.sqlite"), ReadOnly: true}) {
		t.Fatalf("read-only resolution = %+v, %v", got, err)
	}
}

func TestRegistryDoesNotClaimUnattributedLegacyDatabase(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "studynext.sqlite")
	if err := os.WriteFile(legacy, nil, 0600); err != nil {
		t.Fatal(err)
	}
	writeRegistry(t, dir, registry{Version: 1, ActiveID: "missing"})
	if got, err := Resolve(dir); err != nil || got != (Workspace{Path: legacy, ReadOnly: true}) {
		t.Fatalf("unattributed legacy resolution = %+v, %v", got, err)
	}
}

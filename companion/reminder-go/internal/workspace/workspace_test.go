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

func TestResolveRelocatedRegistry(t *testing.T) {
	original := t.TempDir()
	clone := t.TempDir()
	const filename = "primary.sqlite"
	originalDB := filepath.Join(original, "workspaces", filename)
	clonedDB := filepath.Join(clone, "workspaces", filename)
	for path, contents := range map[string]string{originalDB: "original", clonedDB: "cloned"} {
		if err := os.Mkdir(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	active := workspaceRecord{ID: "active", AccountID: "a", PlatformUID: "1234", Path: originalDB, Status: "active"}
	saved := registry{Version: 1, ActiveID: active.ID, Workspaces: []workspaceRecord{active}}
	writeRegistry(t, clone, saved)

	got, err := Resolve(clone)
	if err != nil || got != (Workspace{Path: clonedDB}) {
		t.Fatalf("cloned workspace resolution = %+v, %v", got, err)
	}
	data, err := os.ReadFile(got.Path)
	if err != nil || string(data) != "cloned" {
		t.Fatalf("database at resolved path = %q, %v", data, err)
	}
}

func TestResolveRejectsRelativeTraversal(t *testing.T) {
	dir := t.TempDir()
	active := workspaceRecord{ID: "active", AccountID: "a", PlatformUID: "1234", Path: "../escape.sqlite", Status: "active"}
	saved := registry{Version: 1, ActiveID: active.ID, Workspaces: []workspaceRecord{active}}
	writeRegistry(t, dir, saved)
	if _, err := Resolve(dir); err == nil {
		t.Fatal("accepted an active workspace outside the data directory")
	}
	saved.Pending = &pendingSwitch{WorkspaceID: active.ID, AccountID: active.AccountID, PlatformUID: active.PlatformUID}
	writeRegistry(t, dir, saved)
	if _, err := Resolve(dir); err == nil {
		t.Fatal("accepted a pending workspace outside the data directory")
	}
}

func TestResolveWorkspaceFilePath(t *testing.T) {
	tests := []struct {
		name, raw, expected  string
		atRoot, inWorkspaces bool
	}{
		{name: "trimmed relative", raw: " nested/../active.sqlite ", expected: "active.sqlite"},
		{name: "root is not a file", raw: "."},
		{name: "no path", raw: " \t "},
		{name: "drive relative", raw: "D:drive.sqlite"},
		{name: "contained absolute", raw: "inside", expected: "nested/active.sqlite"},
		{name: "foreign POSIX workspaces takes priority", raw: "/old/workspaces/a.sqlite", expected: "workspaces/a.sqlite", atRoot: true, inWorkspaces: true},
		{name: "Windows drive", raw: "D:\\old\\Workspaces\\a.sqlite", expected: "workspaces/a.sqlite"},
		{name: "Windows UNC", raw: "\\\\server\\share\\WORKSPACES\\a.sqlite", expected: "workspaces/a.sqlite"},
		{name: "root file takes priority", raw: "/old/cache/a.sqlite", expected: "a.sqlite", atRoot: true, inWorkspaces: true},
		{name: "existing legacy filename in workspaces", raw: "/old/cache/studynext.sqlite", expected: "workspaces/studynext.sqlite", inWorkspaces: true},
		{name: "default legacy location", raw: "/old/cache/STUDYNEXT.sqlite", expected: "STUDYNEXT.sqlite"},
		{name: "default workspace location", raw: "/old/cache/a.sqlite", expected: "workspaces/a.sqlite"},
		{name: "no filename", raw: "/old/workspaces/"},
		{name: "dot filename", raw: "D:\\old\\."},
		{name: "dot-dot filename", raw: "\\\\server\\share\\.."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			raw := tt.raw
			if tt.raw == "inside" {
				raw = filepath.Join(dir, "nested", "active.sqlite")
			}
			if tt.atRoot || tt.inWorkspaces {
				base := filepath.Base(filepath.FromSlash(raw))
				if tt.atRoot {
					if err := os.WriteFile(filepath.Join(dir, base), nil, 0600); err != nil {
						t.Fatal(err)
					}
				}
				if tt.inWorkspaces {
					workspaces := filepath.Join(dir, "workspaces")
					if err := os.Mkdir(workspaces, 0700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(filepath.Join(workspaces, base), nil, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			got, err := resolveWorkspaceFilePath(dir, raw)
			if tt.expected == "" {
				if err == nil {
					t.Fatalf("resolved invalid path %q to %q", raw, got)
				}
				return
			}
			want := filepath.Join(dir, filepath.FromSlash(tt.expected))
			if err != nil || got != want {
				t.Fatalf("resolveWorkspaceFilePath(%q) = %q, %v; want %q", raw, got, err, want)
			}
		})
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

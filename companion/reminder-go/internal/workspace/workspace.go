package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

type Workspace struct {
	Path     string
	ReadOnly bool
}

type workspaceRecord struct {
	ID          string `json:"id"`
	AccountID   string `json:"accountId"`
	PlatformUID string `json:"platformUid"`
	Path        string `json:"filePath"`
	Status      string `json:"status"`
}

func (w workspaceRecord) verified() bool {
	return w.Status == "active" && strings.TrimSpace(w.PlatformUID) != "" &&
		strings.TrimSpace(w.AccountID) != "" && w.AccountID != "local" && w.AccountID != "legacy-readonly"
}

func (w workspaceRecord) resolve(dataDir string) (Workspace, error) {
	path, err := resolveWorkspaceFilePath(dataDir, w.Path)
	if err != nil {
		return Workspace{}, fmt.Errorf("workspace %q: %w", w.ID, err)
	}
	return Workspace{Path: path, ReadOnly: w.Status == "readonly"}, nil
}

func isPathWithinDir(root, candidate string) bool {
	if runtime.GOOS == "windows" {
		root, candidate = strings.ToLower(root), strings.ToLower(candidate)
	}
	rel, err := filepath.Rel(root, candidate)
	return err == nil && rel != "." && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)
}

// Validate an existing target or the deepest existing ancestor of a new path.
func checkDatabasePath(dataDir, candidate string) error {
	root, err := filepath.Abs(dataDir)
	if err != nil {
		return err
	}
	path, err := filepath.Abs(candidate)
	if err != nil {
		return err
	}
	invalidPath := errors.New("invalid database path")
	if !isPathWithinDir(root, path) {
		return invalidPath
	}
	canonicalRoot, err := canonicalPath(root)
	if err != nil {
		return fmt.Errorf("resolve data directory: %w", err)
	}
	if info, err := os.Stat(canonicalRoot); err != nil || !info.IsDir() {
		return invalidPath
	}
	for current := path; isPathWithinDir(root, current); current = filepath.Dir(current) {
		// Lstat detects a dangling link instead of treating it as a missing path.
		if _, err := os.Lstat(current); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			return err
		}
		canonical, err := canonicalPath(current)
		if err != nil || !isPathWithinDir(canonicalRoot, canonical) {
			return invalidPath
		}
		if current != path {
			if info, err := os.Stat(canonical); err != nil || !info.IsDir() {
				return invalidPath
			}
		}
		return nil
	}
	return nil // The deepest existing ancestor is the data directory itself.
}

// Keep this registry-path contract in sync with src/main/storage/workspace-path.ts.
func resolveWorkspaceFilePath(dataDir, raw string) (string, error) {
	candidate, err := resolveWorkspacePathLexically(dataDir, raw)
	if err != nil {
		return "", err
	}
	if err := checkDatabasePath(dataDir, candidate); err != nil {
		return "", err
	}
	return candidate, nil
}

func resolveWorkspacePathLexically(dataDir, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	invalidPath := errors.New("invalid database path")
	if raw == "" || strings.ContainsRune(raw, 0) {
		return "", invalidPath
	}
	root, err := filepath.Abs(dataDir)
	if err != nil {
		return "", err
	}

	hasDrive := len(raw) >= 2 && raw[1] == ':' &&
		(('A' <= raw[0] && raw[0] <= 'Z') || ('a' <= raw[0] && raw[0] <= 'z'))
	nativeAbsolute := filepath.IsAbs(raw) || raw[0] == '/' ||
		(runtime.GOOS == "windows" && raw[0] == '\\')
	windowsAbsolute := (hasDrive && len(raw) >= 3 && (raw[2] == '\\' || raw[2] == '/')) ||
		(len(raw) >= 2 && raw[0] == '\\' && raw[1] == '\\')
	if !nativeAbsolute && !windowsAbsolute {
		if hasDrive {
			return "", invalidPath
		}
		candidate := filepath.Join(root, raw)
		if !isPathWithinDir(root, candidate) {
			return "", invalidPath
		}
		return candidate, nil
	}
	if nativeAbsolute {
		candidate, err := filepath.Abs(raw)
		if err == nil && isPathWithinDir(root, candidate) {
			return candidate, nil
		}
	}

	segments := strings.Split(strings.ReplaceAll(raw, "\\", "/"), "/")
	base := segments[len(segments)-1]
	if base == "" || base == "." || base == ".." {
		return "", invalidPath
	}
	parentName := strings.ToLower(segments[len(segments)-2])
	atRoot := filepath.Join(root, base)
	inWorkspaces := filepath.Join(root, "workspaces", base)
	reanchored := inWorkspaces
	if parentName != "workspaces" {
		_, rootErr := os.Stat(atRoot)
		if rootErr == nil {
			reanchored = atRoot
		} else if _, workspacesErr := os.Stat(inWorkspaces); workspacesErr != nil &&
			strings.ToLower(base) == "studynext.sqlite" {
			reanchored = atRoot
		}
	}
	if !isPathWithinDir(root, reanchored) {
		return "", invalidPath
	}
	return reanchored, nil
}

type pendingSwitch struct {
	AccountID   string `json:"accountId"`
	WorkspaceID string `json:"workspaceId"`
	PlatformUID string `json:"platformUid"`
}

type registry struct {
	Version    int               `json:"version"`
	ActiveID   string            `json:"activeWorkspaceId"`
	Workspaces []workspaceRecord `json:"workspaces"`
	Pending    *pendingSwitch    `json:"pendingSwitch"`
}

// Resolve reads the startup selection. Electron owns registry updates and
// migrations, so the companion never completes or clears a pending switch.
func Resolve(dataDir string) (Workspace, error) {
	local := filepath.Join(dataDir, "workspaces", "local.sqlite")
	legacy := filepath.Join(dataDir, "studynext.sqlite")
	contents, err := os.ReadFile(filepath.Join(dataDir, "account-workspaces.json"))
	if errors.Is(err, os.ErrNotExist) {
		if err := checkDatabasePath(dataDir, local); err != nil {
			return Workspace{}, err
		}
		exists, err := fileExists(local)
		if err != nil {
			return Workspace{}, err
		}
		if exists {
			return Workspace{Path: local}, nil
		}
		if err := checkDatabasePath(dataDir, legacy); err != nil {
			return Workspace{}, err
		}
		return Workspace{Path: legacy, ReadOnly: true}, nil
	}
	if err != nil {
		return Workspace{}, fmt.Errorf("read workspace registry: %w", err)
	}

	var saved registry
	if err := json.Unmarshal(contents, &saved); err != nil {
		return Workspace{}, fmt.Errorf("parse workspace registry: %w", err)
	}
	if saved.Version != 1 {
		return Workspace{}, fmt.Errorf("unsupported workspace registry version %d", saved.Version)
	}
	if pending := saved.Pending; pending != nil {
		index := slices.IndexFunc(saved.Workspaces, func(w workspaceRecord) bool {
			return w.ID == pending.WorkspaceID
		})
		if index < 0 {
			return Workspace{}, fmt.Errorf("pending workspace %q is missing", pending.WorkspaceID)
		}
		w := saved.Workspaces[index]
		if !w.verified() || w.AccountID != pending.AccountID || w.PlatformUID != pending.PlatformUID {
			return Workspace{}, fmt.Errorf("pending workspace %q does not match the verified account", w.ID)
		}
		return w.resolve(dataDir)
	}

	if saved.ActiveID != "" {
		index := slices.IndexFunc(saved.Workspaces, func(w workspaceRecord) bool {
			return w.ID == saved.ActiveID
		})
		if index >= 0 {
			active := saved.Workspaces[index]
			if active.Status == "readonly" {
				return active.resolve(dataDir)
			}
			if active.verified() {
				index := slices.IndexFunc(saved.Workspaces, func(w workspaceRecord) bool {
					return w.PlatformUID == active.PlatformUID
				})
				selected := saved.Workspaces[index]
				if selected.Status != "active" || selected.AccountID != active.AccountID {
					return Workspace{}, fmt.Errorf("workspace %q does not match the verified account", selected.ID)
				}
				return selected.resolve(dataDir)
			}
		}
	}

	// With a registry but no verified account, Electron views legacy data as
	// read-only history. There's no need to make a SQLite copy to skip it.
	if err := checkDatabasePath(dataDir, legacy); err != nil {
		return Workspace{}, err
	}
	exists, err := fileExists(legacy)
	if err != nil {
		return Workspace{}, err
	}
	if exists {
		return Workspace{Path: legacy, ReadOnly: true}, nil
	}
	if err := checkDatabasePath(dataDir, local); err != nil {
		return Workspace{}, err
	}
	return Workspace{Path: local}, nil
}

func fileExists(path string) (bool, error) {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.Mode().IsRegular(), nil
}

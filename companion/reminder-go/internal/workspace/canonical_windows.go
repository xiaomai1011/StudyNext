package workspace

import (
	"strings"

	"golang.org/x/sys/windows"
)

// Since Go 1.23, Lstat reports NTFS junctions as ModeIrregular instead of
// ModeSymlink, so filepath.EvalSymlinks can miss them. Resolve through a
// Windows handle that follows both junctions and symlinks.
func canonicalPath(path string) (string, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return "", err
	}
	handle, err := windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(handle)

	buffer := make([]uint16, windows.MAX_PATH)
	for {
		size, err := windows.GetFinalPathNameByHandle(handle, &buffer[0], uint32(len(buffer)), 0)
		if err != nil {
			return "", err
		}
		if size >= uint32(len(buffer)) {
			buffer = make([]uint16, size+1)
			continue
		}
		final := windows.UTF16ToString(buffer[:size])
		if unc, ok := strings.CutPrefix(final, `\\?\UNC\`); ok {
			return `\\` + unc, nil
		}
		return strings.TrimPrefix(final, `\\?\`), nil
	}
}

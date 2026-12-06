package powershell

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

func Quote(value string) string {
	// PowerShell also treats typographic quotation marks as string delimiters.
	return "'" + strings.NewReplacer("'", "''", "‘", "‘‘", "’", "’’").Replace(value) + "'"
}

func Run(ctx context.Context, timeout time.Duration, script string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	systemDir, err := windows.GetSystemDirectory()
	if err != nil {
		return "", err
	}
	prefix := "$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\ntry {\n"
	suffix := "\n} catch {\n[Console]::Error.WriteLine($_.Exception.Message)\nexit 1\n}\n"
	units := utf16.Encode([]rune(prefix + script + suffix))
	encoded := make([]byte, 0, len(units)*2)
	for _, unit := range units {
		encoded = binary.LittleEndian.AppendUint16(encoded, unit)
	}
	command := exec.CommandContext(ctx, filepath.Join(systemDir, "WindowsPowerShell", "v1.0", "powershell.exe"),
		"-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", base64.StdEncoding.EncodeToString(encoded))
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	command.WaitDelay = time.Second
	output, err := command.Output()
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if exit, ok := err.(*exec.ExitError); ok {
		if message := strings.TrimSpace(string(exit.Stderr)); message != "" {
			return "", fmt.Errorf("%s", message)
		}
	}
	return string(output), err
}

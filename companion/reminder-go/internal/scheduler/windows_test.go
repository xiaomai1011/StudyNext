//go:build windows

package scheduler

import (
	"slices"
	"testing"

	"golang.org/x/sys/windows"
)

func TestCommandArguments(t *testing.T) {
	args := []string{"--check-reminders", "--data-dir", `D:\学习 数据\`, "--task-name", `Task "custom"`,
		"--app-id", "com.studynext.desktop", "--icon-path", "file:///D:/icon.png"}
	got := commandArguments(args)
	want := `--check-reminders --data-dir "D:\学习 数据\\" --task-name "Task \"custom\"" --app-id "com.studynext.desktop" --icon-path "file:///D:/icon.png"`
	if got != want {
		t.Fatalf("Task Scheduler arguments = %s, want %s", got, want)
	}
	parsed, err := windows.DecomposeCommandLine("studynext-reminder.exe " + got)
	if err != nil || len(parsed) == 0 || !slices.Equal(parsed[1:], args) {
		t.Errorf("Windows parsed arguments = %q, %v", parsed, err)
	}
}

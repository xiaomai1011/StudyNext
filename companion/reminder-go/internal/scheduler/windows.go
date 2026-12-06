//go:build windows

package scheduler

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"studynext-reminder/internal/powershell"
)

const description = "StudyNext Windows DDL reminder. Safe to remove."

func Reschedule(ctx context.Context, taskName, executable string, args []string, next *time.Time) (*string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, fmt.Errorf("read Task Scheduler principal: %w", err)
	}
	// Inspect the current action before replacing it. An installer or an app
	// that started while this check was running may already have switched it.
	script := []string{
		"$taskName=" + powershell.Quote(taskName),
		"$exe=" + powershell.Quote(filepath.Clean(executable)),
		"$principalUserId=" + powershell.Quote(user.User.Sid.String()),
		"$task=Get-ScheduledTask -TaskName $taskName -TaskPath '\\' -ErrorAction SilentlyContinue",
		"if($task){",
		"  $sid=[string]$task.Principal.UserId",
		"  if($sid -ne $principalUserId){$sid=(New-Object System.Security.Principal.NTAccount($sid)).Translate([System.Security.Principal.SecurityIdentifier]).Value}",
		"  if($sid -ne $principalUserId -or $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or $task.Actions[0].Arguments -notmatch '^--check-reminders( |$)'){throw 'The reminder task belongs to another principal or executable'}",
		"}",
	}
	if next == nil {
		script = append(script, "if($task){Unregister-ScheduledTask -TaskName $taskName -TaskPath '\\' -Confirm:$false}")
	} else {
		script = append(script,
			"$runAt=([DateTimeOffset]::Parse("+powershell.Quote(next.UTC().Format(time.RFC3339Nano))+")).LocalDateTime",
			"$action=New-ScheduledTaskAction -Execute $exe -Argument "+powershell.Quote(commandArguments(args)),
			"$trigger=New-ScheduledTaskTrigger -Once -At $runAt",
			"$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)",
			"$principal=New-ScheduledTaskPrincipal -UserId $principalUserId -LogonType Interactive -RunLevel Limited",
			"Register-ScheduledTask -TaskName $taskName -TaskPath '\\' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "+powershell.Quote(description)+" -Force | Out-Null",
			"$info=Get-ScheduledTaskInfo -TaskName $taskName -TaskPath '\\'",
			"if($info.NextRunTime -and $info.NextRunTime.Year -gt 1900){@{nextRunAt=$info.NextRunTime.ToString('o')}|ConvertTo-Json -Compress}",
		)
	}
	output, err := powershell.Run(ctx, 20*time.Second, strings.Join(script, "\n"))
	if err != nil {
		return nil, fmt.Errorf("update reminder task: %w", err)
	}
	if next == nil {
		return nil, nil
	}
	var result struct {
		NextRunAt string `json:"nextRunAt"`
	}
	if err := json.Unmarshal([]byte(output), &result); err != nil {
		return nil, fmt.Errorf("read next Windows reminder trigger: %w", err)
	}
	actual, err := time.ParseInLocation("2006-01-02T15:04:05", result.NextRunAt, time.Local)
	if err != nil {
		actual, err = time.Parse(time.RFC3339Nano, result.NextRunAt)
	}
	if err != nil {
		return nil, fmt.Errorf("parse next Windows reminder trigger: %w", err)
	}
	value := actual.UTC().Format("2006-01-02T15:04:05.000Z")
	return &value, nil
}

// Keep the action text identical to buildCompanionReminderArguments so
// Electron recognizes the task after the companion moves its trigger.
func commandArguments(args []string) string {
	parts := make([]string, len(args))
	for index, arg := range args {
		if index == 0 || index%2 == 1 {
			parts[index] = arg
			continue
		}
		quoted := windows.EscapeArg(arg + " ")
		parts[index] = strings.TrimSuffix(quoted, ` "`) + trailingBackslashes(arg) + `"`
	}
	return strings.Join(parts, " ")
}

func trailingBackslashes(arg string) string {
	return arg[len(strings.TrimRight(arg, `\`)):]
}

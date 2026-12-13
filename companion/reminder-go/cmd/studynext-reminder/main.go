package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"studynext-reminder/internal/live"
	"studynext-reminder/internal/reminder"
	"studynext-reminder/internal/scheduler"
	"studynext-reminder/internal/state"
	"studynext-reminder/internal/toast"
	"studynext-reminder/internal/workspace"
)

type options struct {
	check, dryRun, commitDryRun, skipReschedule, skipLiveCheck, json bool
	dataDir, taskName, appID, iconPath, now                          string
}

type summary struct {
	reminder.Result
	Engine         string `json:"engine"`
	ElapsedMs      int64  `json:"elapsedMs"`
	SkippedLiveApp bool   `json:"skippedLiveApp"`
	ReadOnly       bool   `json:"readOnly"`
}

func parseArgs(args []string) (options, error) {
	var o options
	flags := flag.NewFlagSet("studynext-reminder", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.BoolVar(&o.check, "check-reminders", false, "check scheduled reminders")
	flags.BoolVar(&o.check, "check", false, "alias for --check-reminders")
	flags.StringVar(&o.dataDir, "data-dir", "", "StudyNext data directory")
	flags.StringVar(&o.taskName, "task-name", "", "Windows scheduled task name")
	flags.StringVar(&o.appID, "app-id", toast.DefaultAppID, "Windows AppUserModelID")
	flags.StringVar(&o.iconPath, "icon-path", "", "toast icon path or file URI")
	flags.StringVar(&o.now, "now", "", "use an RFC3339 check time")
	flags.BoolVar(&o.dryRun, "dry-run", false, "check without showing Windows notifications")
	flags.BoolVar(&o.commitDryRun, "commit-dry-run", false, "persist simulated dry-run deliveries")
	flags.BoolVar(&o.skipReschedule, "skip-reschedule", false, "skip Task Scheduler updates")
	flags.BoolVar(&o.skipLiveCheck, "skip-live-check", false, "skip checking for a live StudyNext process")
	flags.BoolVar(&o.json, "json", false, "write a JSON summary")
	if err := flags.Parse(args); err != nil {
		return o, err
	}
	if flags.NArg() != 0 {
		return o, fmt.Errorf("unexpected positional argument %q", flags.Arg(0))
	}
	if !o.check || strings.TrimSpace(o.dataDir) == "" {
		return o, fmt.Errorf("--check-reminders and --data-dir are required")
	}
	if o.commitDryRun && !o.dryRun {
		return o, fmt.Errorf("--commit-dry-run requires --dry-run")
	}
	return o, nil
}

func (o options) taskArguments() []string {
	args := []string{"--check-reminders", "--data-dir", o.dataDir, "--task-name", o.taskName, "--app-id", o.appID}
	if o.iconPath != "" {
		args = append(args, "--icon-path", o.iconPath)
	}
	return args
}

func toastIconURL(path string) string {
	if path == "" || strings.HasPrefix(path, "file://") {
		return path
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	filename := filepath.ToSlash(absolute)
	uri := url.URL{Scheme: "file", Path: filename}
	if strings.HasPrefix(filename, "//") {
		host, rest, _ := strings.Cut(filename[2:], "/")
		uri.Host, uri.Path = host, "/"+rest
	} else if !strings.HasPrefix(filename, "/") {
		uri.Path = "/" + filename
	}
	return uri.String()
}

func run(ctx context.Context, o options, result *summary) error {
	now := time.Now()
	if o.now != "" {
		var err error
		now, err = time.Parse(time.RFC3339Nano, o.now)
		if err != nil {
			return fmt.Errorf("parse --now: %w", err)
		}
	}
	if !o.skipLiveCheck {
		running, err := live.AppRunning()
		if err != nil {
			return err
		}
		if running {
			result.SkippedLiveApp = true
			return nil
		}
	}
	selected, err := workspace.Resolve(o.dataDir)
	if err != nil {
		return err
	}
	if selected.ReadOnly {
		result.ReadOnly = true
		return nil
	}

	preview := o.dryRun && !o.commitDryRun
	store, err := reminder.OpenStore(ctx, selected.Path, preview)
	if err != nil {
		return fmt.Errorf("open workspace database: %w", err)
	}
	defer store.Close()

	var notifier toast.Notifier = toast.WindowsToastNotifier{AppID: o.appID, IconPath: toastIconURL(o.iconPath)}
	if o.dryRun {
		notifier = toast.DiscardNotifier{}
	}
	checkOptions := reminder.Options{Now: now, Preview: preview, Notifier: notifier}
	if o.now == "" {
		checkOptions.Clock = time.Now
	}
	check, checkErr := reminder.Check(ctx, store, checkOptions)
	result.Result = check
	if preview {
		return checkErr
	}

	deliveryError, err := store.LatestDeliveryError(ctx)
	if err != nil {
		result.Errors = append(result.Errors, fmt.Sprintf("read latest delivery error: %v", err))
	}
	if checkErr != nil {
		message := checkErr.Error()
		deliveryError = &message
		result.Errors = append(result.Errors, message)
	} else if deliveryError == nil && len(check.Errors) > 0 {
		message := strings.Join(check.Errors[:min(3, len(check.Errors))], "；")
		deliveryError = &message
	}

	var schedule *state.Schedule
	if checkErr == nil && !o.skipReschedule && o.taskName != "" {
		schedule = updateSchedule(ctx, o, check, now)
		if schedule.Error != nil {
			result.Errors = append(result.Errors, *schedule.Error)
		}
	}
	return state.Record(o.dataDir, state.Check{At: check.CheckedAt, Delivered: check.Delivered, DeliveryError: deliveryError}, schedule)
}

func updateSchedule(ctx context.Context, o options, result reminder.Result, now time.Time) *state.Schedule {
	schedule := &state.Schedule{}
	var next *time.Time
	if result.NotificationsEnabled && result.NextReminderAt != nil {
		trigger, err := time.Parse(time.RFC3339Nano, *result.NextReminderAt)
		if err != nil {
			message := err.Error()
			schedule.Error = &message
			return schedule
		}
		if o.now == "" {
			now = time.Now()
		}
		if trigger.Before(now) {
			trigger = now
		}
		trigger = trigger.Add(2 * time.Second)
		next = &trigger
		scheduledFor := trigger.UTC().Format("2006-01-02T15:04:05.000Z")
		schedule.ScheduledFor = &scheduledFor
	}
	executable, err := os.Executable()
	if err == nil {
		schedule.NextRunAt, err = scheduler.Reschedule(ctx, o.taskName, executable, o.taskArguments(), next)
	}
	if err != nil {
		message := err.Error()
		schedule.Error = &message
	}
	schedule.Registered = next != nil && err == nil
	return schedule
}

func main() {
	started := time.Now()
	result := summary{Engine: "go-companion", Result: reminder.Result{Errors: []string{}}}
	o, err := parseArgs(os.Args[1:])
	if err == nil {
		err = run(context.Background(), o, &result)
	}
	if err != nil {
		result.Errors = append(result.Errors, err.Error())
	}
	result.ElapsedMs = time.Since(started).Milliseconds()
	if o.json {
		if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	} else {
		for _, message := range result.Errors {
			fmt.Fprintln(os.Stderr, message)
		}
	}
	if len(result.Errors) > 0 {
		os.Exit(1)
	}
}

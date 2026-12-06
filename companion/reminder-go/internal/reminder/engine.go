package reminder

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"studynext-reminder/internal/toast"
)

const (
	catchUpWindow       = 30 * time.Minute
	deliveryMaxAttempts = 4
	isoLayout           = "2006-01-02T15:04:05.000Z"
)

// Matches UNKNOWN_DUE_AT in src/shared/constants.ts.
var unknownDue = time.Date(2099, time.December, 31, 15, 59, 59, 0, time.UTC)

var deliveryRetryDelays = [deliveryMaxAttempts - 1]time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute}

type Result struct {
	CheckedAt            string   `json:"checkedAt"`
	Candidates           int      `json:"candidates"`
	Delivered            int      `json:"delivered"`
	Failed               int      `json:"failed"`
	RetriesScheduled     int      `json:"retriesScheduled"`
	RetriesExhausted     int      `json:"retriesExhausted"`
	Errors               []string `json:"errors"`
	NextReminderAt       *string  `json:"nextReminderAt"`
	NotificationsEnabled bool     `json:"-"`
}

type Options struct {
	Now      time.Time
	Preview  bool
	Notifier toast.Notifier
}

type candidate struct {
	rule
	key          string
	due          time.Time
	scheduledFor string
}

func newResult(now time.Time) Result {
	return Result{CheckedAt: isoTime(now), Errors: []string{}}
}

// Check processes normal and retry candidates from the same database used by
// Electron. A preview reads the queue without claiming or changing any row.
func Check(ctx context.Context, store *Store, options Options) (Result, error) {
	now := options.Now.Truncate(time.Millisecond)
	result := newResult(now)
	var err error
	result.NotificationsEnabled, err = store.notificationsEnabled(ctx)
	if err != nil {
		return result, err
	}
	var nextNormal time.Time
	if result.NotificationsEnabled {
		candidates, next, exhausted, err := collect(ctx, store, now, options.Preview)
		if err != nil {
			return result, err
		}
		nextNormal = next
		result.Candidates = len(candidates)
		result.RetriesExhausted = exhausted
		if !options.Preview {
			for _, c := range candidates {
				if err := deliver(ctx, store, options, c, now, &result); err != nil {
					return result, fmt.Errorf("deliver reminder %s: %w", c.key, err)
				}
			}
		}
	}

	nextRetry, err := store.nextRetry(ctx)
	if err != nil {
		return result, err
	}
	retryTime := parseTime(nextRetry.String)
	if earlier(retryTime, nextNormal) {
		nextNormal = retryTime
	}
	if !nextNormal.IsZero() {
		value := isoTime(nextNormal)
		result.NextReminderAt = &value
	}
	return result, nil
}

func collect(ctx context.Context, store *Store, now time.Time, preview bool) ([]candidate, time.Time, int, error) {
	rules, err := store.listRules(ctx)
	if err != nil {
		return nil, time.Time{}, 0, err
	}
	var candidates []candidate
	var next time.Time
	valid := make(map[string]candidate, len(rules))
	queued := make(map[string]bool)
	for _, r := range rules {
		due := parseTime(r.dueAt)
		if due.IsZero() || !due.After(now) || !due.Before(unknownDue) {
			continue
		}
		scheduled := due.Add(-time.Duration(r.offsetMinutes) * time.Minute)
		c := candidate{
			rule:         r,
			key:          fmt.Sprintf("%s:%s:%s", r.taskID, r.ruleID, r.dueAt),
			due:          due,
			scheduledFor: isoTime(scheduled),
		}
		valid[c.key] = c
		if scheduled.After(now) {
			if earlier(scheduled, next) {
				next = scheduled
			}
			continue
		}
		if now.Sub(scheduled) > catchUpWindow {
			continue
		}
		if r.delivered {
			if r.attemptCount.Valid && !preview {
				if err := store.clearDeliveredFailure(ctx, c); err != nil {
					return nil, next, 0, err
				}
			}
			continue
		}
		if !retryBlocked(r.attemptCount, r.nextRetryAt, now) {
			candidates = append(candidates, c)
			queued[c.key] = true
		}
	}

	failures, err := store.listDueFailures(ctx, isoTime(now))
	if err != nil {
		return nil, next, 0, err
	}
	exhausted := 0
	for _, f := range failures {
		if queued[f.key] {
			continue
		}
		c, ok := valid[f.key]
		if !ok || c.taskID != f.taskID || c.ruleID != f.ruleID || c.dueAt != f.dueAt || c.scheduledFor != f.scheduledFor {
			if !preview {
				if err := store.exhaustFailure(ctx, f); err != nil {
					return nil, next, exhausted, err
				}
			}
			exhausted++
			continue
		}
		if c.delivered {
			if !preview {
				if err := store.clearDeliveredFailure(ctx, c); err != nil {
					return nil, next, exhausted, err
				}
			}
			continue
		}
		candidates = append(candidates, c)
	}
	return candidates, next, exhausted, nil
}

func deliver(ctx context.Context, store *Store, options Options, c candidate, now time.Time, result *Result) error {
	claimed, previousAttempts, err := store.claim(ctx, c, now)
	if err != nil || !claimed {
		return err
	}

	err = options.Notifier.Notify(ctx, toast.Reminder{
		TaskID: c.taskID, TaskTitle: c.title, CourseName: c.courseName,
		DueAt: c.due, OffsetMinutes: c.offsetMinutes,
	})
	if err == nil {
		result.Delivered++
		return store.clearFailure(ctx, c.key)
	}
	result.Failed++
	result.Errors = append(result.Errors, err.Error())
	attempts := previousAttempts + 1
	retryAt := decideRetry(attempts, c.due, now)
	if err := store.recordFailure(ctx, c, attempts, err, now, retryAt); err != nil {
		return err
	}
	if retryAt != nil {
		result.RetriesScheduled++
	} else {
		result.RetriesExhausted++
	}
	return nil
}

func decideRetry(attempts int, due, now time.Time) *string {
	if attempts < 1 || attempts >= deliveryMaxAttempts {
		return nil
	}
	retryAt := now.Add(deliveryRetryDelays[attempts-1])
	if !retryAt.Before(due) {
		return nil
	}
	value := isoTime(retryAt)
	return &value
}

func retryBlocked(attempts sql.NullInt64, retry sql.NullString, now time.Time) bool {
	return attempts.Valid && (!retry.Valid || parseTime(retry.String).After(now))
}

func earlier(a, b time.Time) bool {
	return !a.IsZero() && (b.IsZero() || a.Before(b))
}

func isoTime(t time.Time) string { return t.UTC().Format(isoLayout) }

func parseTime(value string) time.Time {
	value = strings.TrimSpace(value)
	value = strings.Replace(value, " ", "T", 1)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04Z07:00", time.DateOnly} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.Truncate(time.Millisecond)
		}
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04"} {
		if parsed, err := time.ParseInLocation(layout, value, time.Local); err == nil {
			return parsed.Truncate(time.Millisecond)
		}
	}
	return time.Time{}
}

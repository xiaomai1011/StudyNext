package reminder

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"studynext-reminder/internal/toast"
)

const testSchema = `
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE courses(id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE tasks(id TEXT PRIMARY KEY, title TEXT NOT NULL, course_id TEXT REFERENCES courses(id),
  status TEXT NOT NULL, due_at TEXT NOT NULL, submission_closed INTEGER NOT NULL DEFAULT 0, archived_at TEXT);
CREATE TABLE task_reminders(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  offset_minutes INTEGER NOT NULL, enabled INTEGER NOT NULL);
CREATE TABLE notification_deliveries(dedupe_key TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  rule_id TEXT NOT NULL REFERENCES task_reminders(id), due_at TEXT NOT NULL, scheduled_for TEXT NOT NULL,
  delivered_at TEXT NOT NULL);
CREATE TABLE notification_delivery_failures(dedupe_key TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
  rule_id TEXT NOT NULL REFERENCES task_reminders(id), due_at TEXT NOT NULL, scheduled_for TEXT NOT NULL,
  attempt_count INTEGER NOT NULL, last_error TEXT NOT NULL, last_attempt_at TEXT NOT NULL, next_retry_at TEXT);
INSERT INTO courses VALUES('course', '计算机导论');`

var testNow = time.Date(2026, time.November, 22, 10, 0, 0, 0, time.UTC)

type notifierFunc func(context.Context, toast.Reminder) error

func (fn notifierFunc) Notify(ctx context.Context, reminder toast.Reminder) error {
	return fn(ctx, reminder)
}

func legacyFixturePath(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "study & next.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(testSchema); err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func fixture(t *testing.T) (*Store, string) {
	t.Helper()
	path := legacyFixturePath(t)
	store, err := OpenStore(t.Context(), path, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	if store.hasPlatformStatusKind {
		t.Fatal("legacy schema unexpectedly has platform_status_kind")
	}
	return store, path
}

func platformFixture(t *testing.T) (*Store, string) {
	t.Helper()
	path := legacyFixturePath(t)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`ALTER TABLE tasks ADD COLUMN platform_status_kind TEXT NOT NULL DEFAULT 'unknown'`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(t.Context(), path, false)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	if !store.hasPlatformStatusKind {
		t.Fatal("platform_status_kind column was not detected")
	}
	return store, path
}

func execFixture(t *testing.T, store *Store, query string, args ...any) {
	t.Helper()
	if _, err := store.db.ExecContext(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func addTask(t *testing.T, store *Store, id, due string, offset int) {
	t.Helper()
	execFixture(t, store, `INSERT INTO tasks(id, title, course_id, status, due_at) VALUES (?, ?, 'course', 'todo', ?)`, id, "实验报告", due)
	execFixture(t, store, `INSERT INTO task_reminders VALUES (?, ?, ?, 1)`, id+"-rule", id, offset)
}

func addPlatformTask(t *testing.T, store *Store, id, due, kind string, offset int) {
	t.Helper()
	addTask(t, store, id, due, offset)
	execFixture(t, store, `UPDATE tasks SET platform_status_kind = ? WHERE id = ?`, kind, id)
}

func check(t *testing.T, store *Store, options Options) Result {
	t.Helper()
	result, err := Check(t.Context(), store, options)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func assertNext(t *testing.T, result Result, want string) {
	t.Helper()
	if result.NextReminderAt == nil {
		if want != "" {
			t.Fatalf("next reminder is nil, want %s", want)
		}
		return
	}
	if *result.NextReminderAt != want {
		t.Fatalf("next reminder is %s, want %s", *result.NextReminderAt, want)
	}
}

func TestCandidateWindowAndDedupe(t *testing.T) {
	store, path := fixture(t)
	for _, item := range []struct{ id, due string }{
		{"due", "2026-11-22T10:30:00.000Z"},
		{"future", "2026-11-22T13:00:00+01:00"},
		{"done", "2026-11-22T11:00:00.000Z"},
		{"closed", "2026-11-22T11:00:00.000Z"},
		{"archived", "2026-11-22T11:00:00.000Z"},
		{"disabled", "2026-11-22T11:00:00.000Z"},
		{"already-due", "2026-11-22T10:00:00.000Z"},
		{"outside-window", "2026-11-22T10:29:59.999Z"},
		{"unknown", "2099-12-31T23:59:59+08:00"},
		{"after-sentinel", "2100-01-01T00:00:00Z"},
		{"invalid", "not a date"},
		{"empty", ""},
	} {
		addTask(t, store, item.id, item.due, 60)
	}
	execFixture(t, store, `UPDATE tasks SET status = 'done' WHERE id = 'done';
		UPDATE tasks SET submission_closed = 1 WHERE id = 'closed';
		UPDATE tasks SET archived_at = '2026-11-01T00:00:00.000Z' WHERE id = 'archived';
		UPDATE task_reminders SET enabled = 0 WHERE task_id = 'disabled';`)

	readOnly, err := OpenStore(t.Context(), path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer readOnly.Close()
	preview := check(t, readOnly, Options{Now: testNow, Preview: true})
	if preview.Candidates != 1 || preview.Delivered != 0 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	assertNext(t, preview, "2026-11-22T11:00:00.000Z")

	options := Options{Now: testNow, Notifier: notifierFunc(func(_ context.Context, r toast.Reminder) error {
		if r.TaskID != "due" || r.CourseName != "计算机导论" || r.TaskTitle != "实验报告" || r.OffsetMinutes != 60 {
			t.Errorf("unexpected toast: %+v", r)
		}
		return nil
	})}
	if result := check(t, store, options); result.Delivered != 1 || result.Candidates != 1 {
		t.Fatalf("unexpected check: %+v", result)
	}
	if result := check(t, store, options); result.Delivered != 0 || result.Candidates != 0 {
		t.Fatalf("unexpected second check: %+v", result)
	}
}

func TestRetryBackoffAndExhaustion(t *testing.T) {
	store, _ := fixture(t)
	addTask(t, store, "task", "2026-11-22T10:30:00.000Z", 60)
	failure := errors.New("toast unavailable")
	notifier := notifierFunc(func(context.Context, toast.Reminder) error { return failure })
	for index, minutes := range []int{0, 1, 6, 21} {
		now := testNow.Add(time.Duration(minutes) * time.Minute)
		result := check(t, store, Options{Now: now, Notifier: notifier})
		if result.Failed != 1 || result.Delivered != 0 || result.Errors[0] != failure.Error() {
			t.Fatalf("unexpected attempt %d: %+v", index+1, result)
		}
		var attempts int
		var next sql.NullString
		var claims int
		if err := store.db.QueryRow(`SELECT attempt_count, next_retry_at, (SELECT COUNT(*) FROM notification_deliveries)
			FROM notification_delivery_failures`).Scan(&attempts, &next, &claims); err != nil {
			t.Fatal(err)
		}
		if attempts != index+1 || claims != 0 {
			t.Fatalf("attempt count %d, retained %d claims", attempts, claims)
		}
		if index == 3 {
			assertNext(t, result, "")
			if next.Valid || result.RetriesExhausted != 1 {
				t.Fatalf("the fourth attempt must exhaust retries: %+v", result)
			}
		} else {
			want := isoTime(now.Add([]time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute}[index]))
			assertNext(t, result, want)
			if !next.Valid || next.String != want || result.RetriesScheduled != 1 {
				t.Fatalf("attempt %d did not schedule %s: %+v", index+1, want, result)
			}
		}
	}
	if result := check(t, store, Options{Now: testNow.Add(22 * time.Minute), Notifier: notifier}); result.Candidates != 0 {
		t.Fatalf("unexpected retry after exhaustion: %+v", result)
	}
}

func TestRetryDeadlineAndStaleCandidate(t *testing.T) {
	store, _ := fixture(t)
	addTask(t, store, "deadline", "2026-11-22T10:01:00.000Z", 5)
	addTask(t, store, "stale", "2026-11-22T10:20:00.000Z", 60)
	staleKey := "stale:stale-rule:2026-11-22T10:20:00.000Z"
	execFixture(t, store, `INSERT INTO notification_delivery_failures VALUES
		(?, 'stale', 'stale-rule', '2026-11-22T10:20:00.000Z', '2026-11-22T09:15:00.000Z', 1, 'old rule', ?, ?)`,
		staleKey, isoTime(testNow.Add(-time.Minute)), isoTime(testNow))
	result := check(t, store, Options{Now: testNow, Notifier: notifierFunc(func(_ context.Context, r toast.Reminder) error {
		if r.TaskID != "deadline" {
			t.Errorf("notified a stale candidate: %s", r.TaskID)
		}
		return errors.New("toast unavailable")
	})})
	assertNext(t, result, "")
	if result.Candidates != 1 || result.RetriesExhausted != 2 || result.Failed != 1 {
		t.Fatalf("unexpected stale or deadline result: %+v", result)
	}
	var retry sql.NullString
	if err := store.db.QueryRow("SELECT next_retry_at FROM notification_delivery_failures WHERE dedupe_key = ?", staleKey).Scan(&retry); err != nil || retry.Valid {
		t.Fatalf("stale retry was not exhausted: %v, %v", retry, err)
	}
}

func TestNotificationSetting(t *testing.T) {
	store, _ := fixture(t)
	addTask(t, store, "task", "2026-11-22T10:30:00.000Z", 60)
	addTask(t, store, "future", "2026-11-22T12:00:00.000Z", 60)
	execFixture(t, store, "INSERT INTO settings VALUES ('notificationsEnabled', 'false')")
	execFixture(t, store, `INSERT INTO notification_delivery_failures VALUES
		('task:task-rule:2026-11-22T10:30:00.000Z', 'task', 'task-rule', '2026-11-22T10:30:00.000Z',
		'2026-11-22T09:30:00.000Z', 1, 'old error', '2026-11-22T09:59:00.000Z', '2026-11-22T10:05:00.000Z')`)
	result := check(t, store, Options{Now: testNow, Notifier: notifierFunc(func(context.Context, toast.Reminder) error {
		return fmt.Errorf("notification setting ignored")
	})})
	if result.NotificationsEnabled || result.Candidates != 0 {
		t.Fatalf("unexpected result with notifications disabled: %+v", result)
	}
	assertNext(t, result, "2026-11-22T10:05:00.000Z")
	execFixture(t, store, "UPDATE settings SET value = 'invalid JSON'")
	if result := check(t, store, Options{Now: testNow, Preview: true}); !result.NotificationsEnabled {
		t.Fatalf("invalid JSON must use the default setting: %+v", result)
	}
}

func TestLegacyDeliveryIsPreservedByPreviewAndMigration(t *testing.T) {
	path := legacyFixturePath(t)
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	legacy := &Store{db: db}
	addTask(t, legacy, "task", "2026-11-22T10:30:00.000Z", 60)
	execFixture(t, legacy, `INSERT INTO notification_deliveries VALUES
		('task:task-rule:2026-11-22T10:30:00.000Z', 'task', 'task-rule', '2026-11-22T10:30:00.000Z',
		'2026-11-22T09:30:00.000Z', '2026-11-22T09:30:00.000Z')`)
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}

	ctx := t.Context()
	preview, err := OpenStore(ctx, path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer preview.Close()
	missing, err := missingLeaseColumns(ctx, preview.db)
	if len(missing) != 3 || err != nil {
		t.Fatalf("preview altered the legacy schema: %v, %v", missing, err)
	}
	if result := check(t, preview, Options{Now: testNow, Preview: true}); result.Candidates != 0 {
		t.Fatalf("preview replayed a legacy delivery: %+v", result)
	}

	writable, err := OpenStore(ctx, path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer writable.Close()
	var status string
	if err := writable.db.QueryRow("SELECT status FROM notification_deliveries").Scan(&status); err != nil || status != "delivered" {
		t.Fatalf("migration did not preserve delivery: %s, %v", status, err)
	}
}

func TestRecoversExpiredLeaseOutsideCatchUpWindow(t *testing.T) {
	store, path := fixture(t)
	addTask(t, store, "task", "2026-11-22T10:30:00.000Z", 60)
	ctx := t.Context()
	candidates, _, _, err := collect(ctx, store, testNow, false)
	if err != nil || len(candidates) != 1 {
		t.Fatalf("initial candidates: %v, %v", candidates, err)
	}
	c := candidates[0]
	claim, err := store.claim(ctx, c, testNow)
	if err != nil || claim == nil {
		t.Fatalf("initial claim: %v, %v", claim, err)
	}

	other, err := OpenStore(ctx, path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	if duplicate, err := other.claim(ctx, c, testNow); duplicate != nil || err != nil {
		t.Fatalf("second worker claimed an active lease: %v, %v", duplicate, err)
	}
	result := check(t, other, Options{Now: testNow, Notifier: notifierFunc(func(context.Context, toast.Reminder) error {
		t.Error("an unexpired lease must block delivery")
		return nil
	})})
	if result.Delivered != 0 {
		t.Fatalf("active lease did not block delivery: %+v", result)
	}
	expiry := testNow.Add(deliveryLease)
	assertNext(t, result, isoTime(expiry))

	var calls int
	result = check(t, other, Options{Now: expiry, Notifier: notifierFunc(func(context.Context, toast.Reminder) error {
		calls++
		if confirmed, err := store.confirm(ctx, claim, expiry); confirmed || err != nil {
			t.Errorf("stale owner confirmed the new claim: %v, %v", confirmed, err)
		}
		if recorded, _, err := store.recordFailure(ctx, c, claim, errors.New("stale failure"), expiry); recorded || err != nil {
			t.Errorf("stale owner released the new claim: %v, %v", recorded, err)
		}
		return nil
	})})
	if result.Delivered != 1 || result.Candidates != 1 || calls != 1 {
		t.Fatalf("lease was not recovered: %+v, notifications: %d", result, calls)
	}
	assertNext(t, result, "")

	var status, deliveredAt string
	var token, lease sql.NullString
	if err := other.db.QueryRow(`SELECT status, delivered_at, claim_token, lease_expires_at
		FROM notification_deliveries WHERE dedupe_key = ?`, c.key).Scan(&status, &deliveredAt, &token, &lease); err != nil {
		t.Fatal(err)
	}
	if status != "delivered" || deliveredAt != isoTime(expiry) || token.Valid || lease.Valid {
		t.Fatalf("unexpected confirmed lease: %s %s %v %v", status, deliveredAt, token, lease)
	}
}

func TestPlatformStatusSkipsSettledTasks(t *testing.T) {
	store, path := platformFixture(t)
	settledKinds := []string{"submitted", "pending_review", "reviewed", "done"}
	for _, kind := range settledKinds {
		addPlatformTask(t, store, "settled-"+kind, "2026-11-22T10:30:00.000Z", kind, 60)
	}
	addPlatformTask(t, store, "active-not-submitted", "2026-11-22T10:30:00.000Z", "not_submitted", 60)
	addPlatformTask(t, store, "active-unknown", "2026-11-22T10:30:00.000Z", "unknown", 60)
	addPlatformTask(t, store, "future-not-submitted", "2026-11-22T12:00:00.000Z", "not_submitted", 60)

	readOnly, err := OpenStore(t.Context(), path, true)
	if err != nil {
		t.Fatal(err)
	}
	defer readOnly.Close()
	if !readOnly.hasPlatformStatusKind {
		t.Fatal("read-only preview did not detect platform_status_kind")
	}
	preview := check(t, readOnly, Options{Now: testNow, Preview: true})
	if preview.Candidates != 2 || preview.Delivered != 0 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	assertNext(t, preview, "2026-11-22T11:00:00.000Z")

	delivered := map[string]bool{}
	result := check(t, store, Options{Now: testNow, Notifier: notifierFunc(func(_ context.Context, r toast.Reminder) error {
		delivered[r.TaskID] = true
		return nil
	})})
	if result.Candidates != 2 || result.Delivered != 2 || result.Failed != 0 {
		t.Fatalf("unexpected check: %+v", result)
	}
	if !delivered["active-not-submitted"] || !delivered["active-unknown"] || len(delivered) != 2 {
		t.Fatalf("unexpected delivered tasks: %v", delivered)
	}
	assertNext(t, result, "2026-11-22T11:00:00.000Z")

	ctx := t.Context()
	for _, kind := range settledKinds {
		id := "settled-" + kind
		c := candidate{
			rule:         rule{taskID: id, ruleID: id + "-rule", dueAt: "2026-11-22T10:30:00.000Z", offsetMinutes: 60},
			key:          id + ":" + id + "-rule:2026-11-22T10:30:00.000Z",
			due:          parseTime("2026-11-22T10:30:00.000Z"),
			scheduledFor: "2026-11-22T09:30:00.000Z",
		}
		claim, err := store.claim(ctx, c, testNow)
		if err != nil {
			t.Fatal(err)
		}
		if claim != nil {
			t.Fatalf("claimed settled task %s", kind)
		}
		execFixture(t, store, `INSERT INTO notification_delivery_failures
			(dedupe_key, task_id, rule_id, due_at, scheduled_for, attempt_count, last_error, last_attempt_at, next_retry_at)
			VALUES (?, ?, ?, ?, ?, 1, 'old', ?, ?)`,
			c.key, id, id+"-rule", c.dueAt, c.scheduledFor, isoTime(testNow.Add(-time.Minute)), isoTime(testNow))
	}
	retry, err := store.nextRetry(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if retry.Valid {
		t.Fatalf("settled failure counted as next retry: %v", retry)
	}
	exhausted := check(t, store, Options{Now: testNow, Notifier: notifierFunc(func(_ context.Context, r toast.Reminder) error {
		t.Errorf("notified settled task %s", r.TaskID)
		return nil
	})})
	if exhausted.Candidates != 0 || exhausted.RetriesExhausted != 4 || exhausted.Delivered != 0 {
		t.Fatalf("unexpected exhausted check: %+v", exhausted)
	}
	assertNext(t, exhausted, "2026-11-22T11:00:00.000Z")

	execFixture(t, store, `INSERT INTO notification_delivery_failures
		(dedupe_key, task_id, rule_id, due_at, scheduled_for, attempt_count, last_error, last_attempt_at, next_retry_at)
		VALUES (?, 'future-not-submitted', 'future-not-submitted-rule', ?, ?, 1, 'retry', ?, ?)`,
		"future-not-submitted:future-not-submitted-rule:2026-11-22T12:00:00.000Z",
		"2026-11-22T12:00:00.000Z", "2026-11-22T11:00:00.000Z", isoTime(testNow.Add(-time.Minute)), "2026-11-22T10:05:00.000Z")
	retry, err = store.nextRetry(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !retry.Valid || retry.String != "2026-11-22T10:05:00.000Z" {
		t.Fatalf("active retry was filtered: %v", retry)
	}
}

func TestConcurrentChecksClaimOnce(t *testing.T) {
	store, path := fixture(t)
	other, err := OpenStore(t.Context(), path, false)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	addTask(t, store, "task", "2026-11-22T10:30:00.000Z", 60)
	var delivered atomic.Int32
	options := Options{Now: testNow, Notifier: notifierFunc(func(context.Context, toast.Reminder) error {
		delivered.Add(1)
		return nil
	})}
	start := make(chan struct{})
	finished := make(chan error, 2)
	for _, connection := range []*Store{store, other} {
		go func() {
			<-start
			_, err := Check(t.Context(), connection, options)
			finished <- err
		}()
	}
	close(start)
	for range 2 {
		if err := <-finished; err != nil {
			t.Error(err)
		}
	}
	if count := delivered.Load(); count != 1 {
		t.Fatalf("%d notifications delivered, want 1", count)
	}
}

package reminder

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
}

func OpenStore(ctx context.Context, path string, readOnly bool) (*Store, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	filename := filepath.ToSlash(absolute)
	uri := url.URL{Scheme: "file", Path: filename}
	if strings.HasPrefix(filename, "//") || !strings.HasPrefix(filename, "/") {
		// Drive roots need a leading slash. UNC paths keep both of theirs
		// inside the URI path, since SQLite rejects remote URI authorities.
		uri.Path = "/" + filename
	}
	mode := "rw"
	if readOnly {
		mode = "ro"
	}
	query := url.Values{
		"mode":    {mode},
		"_pragma": {"busy_timeout(3000)", "foreign_keys(1)"},
		"_txlock": {"immediate"},
	}
	uri.RawQuery = query.Encode()
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) notificationsEnabled(ctx context.Context) (bool, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = 'notificationsEnabled'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	var enabled *bool
	if err := json.Unmarshal([]byte(raw), &enabled); err != nil || enabled == nil {
		return true, nil
	}
	return *enabled, nil
}

type rule struct {
	taskID        string
	title         string
	courseName    string
	dueAt         string
	ruleID        string
	offsetMinutes int
	delivered     bool
	attemptCount  sql.NullInt64
	nextRetryAt   sql.NullString
}

func (s *Store) listRules(ctx context.Context) ([]rule, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT t.id, t.title, COALESCE(c.name, ''), t.due_at, r.id, r.offset_minutes,
		       EXISTS(SELECT 1 FROM notification_deliveries d
		              WHERE d.task_id = t.id AND d.rule_id = r.id AND d.due_at = t.due_at),
		       f.attempt_count, f.next_retry_at
		FROM tasks t
		JOIN task_reminders r ON r.task_id = t.id AND r.enabled = 1
		LEFT JOIN courses c ON c.id = t.course_id
		LEFT JOIN notification_delivery_failures f
		  ON f.dedupe_key = t.id || ':' || r.id || ':' || t.due_at
		WHERE t.status = 'todo' AND t.submission_closed = 0 AND t.archived_at IS NULL
		ORDER BY t.due_at ASC, r.offset_minutes DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rules []rule
	for rows.Next() {
		var r rule
		if err := rows.Scan(&r.taskID, &r.title, &r.courseName, &r.dueAt, &r.ruleID, &r.offsetMinutes,
			&r.delivered, &r.attemptCount, &r.nextRetryAt); err != nil {
			return nil, err
		}
		rules = append(rules, r)
	}
	return rules, rows.Err()
}

type deliveryFailure struct {
	key          string
	taskID       string
	ruleID       string
	dueAt        string
	scheduledFor string
	nextRetryAt  string
}

func (s *Store) listDueFailures(ctx context.Context, now string) ([]deliveryFailure, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT dedupe_key, task_id, rule_id, due_at, scheduled_for, next_retry_at
		FROM notification_delivery_failures
		WHERE next_retry_at IS NOT NULL AND next_retry_at <= ?
		ORDER BY next_retry_at ASC LIMIT 50`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var failures []deliveryFailure
	for rows.Next() {
		var f deliveryFailure
		if err := rows.Scan(&f.key, &f.taskID, &f.ruleID, &f.dueAt, &f.scheduledFor, &f.nextRetryAt); err != nil {
			return nil, err
		}
		failures = append(failures, f)
	}
	return failures, rows.Err()
}

func (s *Store) nextRetry(ctx context.Context) (sql.NullString, error) {
	var next sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT MIN(next_retry_at) FROM notification_delivery_failures
		WHERE next_retry_at IS NOT NULL`).Scan(&next)
	return next, err
}

func (s *Store) LatestDeliveryError(ctx context.Context) (*string, error) {
	var last string
	err := s.db.QueryRowContext(ctx, `SELECT last_error FROM notification_delivery_failures
		ORDER BY last_attempt_at DESC LIMIT 1`).Scan(&last)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &last, nil
}

func (s *Store) claim(ctx context.Context, c candidate, now time.Time) (bool, int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, 0, err
	}
	defer tx.Rollback()

	// Recheck the schedule and retry under the same write lock as the claim.
	// Another process may have delivered, backed off, or edited the task.
	var attempts sql.NullInt64
	var retryAt sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT f.attempt_count, f.next_retry_at
		FROM tasks t JOIN task_reminders r ON r.task_id = t.id
		LEFT JOIN notification_delivery_failures f ON f.dedupe_key = ?
		WHERE t.id = ? AND r.id = ? AND t.due_at = ? AND r.offset_minutes = ? AND r.enabled = 1
		  AND t.status = 'todo' AND t.submission_closed = 0 AND t.archived_at IS NULL
		  AND NOT EXISTS(SELECT 1 FROM notification_deliveries d
		                 WHERE d.task_id = t.id AND d.rule_id = r.id AND d.due_at = t.due_at)`,
		c.key, c.taskID, c.ruleID, c.dueAt, c.offsetMinutes).Scan(&attempts, &retryAt)
	if errors.Is(err, sql.ErrNoRows) {
		return false, 0, nil
	}
	if err != nil || retryBlocked(attempts, retryAt, now) {
		return false, 0, err
	}

	result, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO notification_deliveries
		(dedupe_key, task_id, rule_id, due_at, scheduled_for, delivered_at)
		VALUES (?, ?, ?, ?, ?, ?)`, c.key, c.taskID, c.ruleID, c.dueAt, c.scheduledFor, isoTime(now))
	if err != nil {
		return false, 0, err
	}
	changes, err := result.RowsAffected()
	if err != nil || changes == 0 {
		return false, 0, err
	}
	return true, int(attempts.Int64), tx.Commit()
}

func (s *Store) clearFailure(ctx context.Context, key string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM notification_delivery_failures WHERE dedupe_key = ?", key)
	return err
}

func (s *Store) clearDeliveredFailure(ctx context.Context, c candidate) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM notification_delivery_failures WHERE dedupe_key = ?
		AND EXISTS(SELECT 1 FROM notification_deliveries
		           WHERE task_id = ? AND rule_id = ? AND due_at = ?)`, c.key, c.taskID, c.ruleID, c.dueAt)
	return err
}

func (s *Store) exhaustFailure(ctx context.Context, failure deliveryFailure) error {
	_, err := s.db.ExecContext(ctx, `UPDATE notification_delivery_failures SET next_retry_at = NULL
		WHERE dedupe_key = ? AND next_retry_at = ?`, failure.key, failure.nextRetryAt)
	return err
}

func (s *Store) recordFailure(ctx context.Context, c candidate, attempts int, deliveryErr error, now time.Time, retryAt *string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Publish the retry and release its claim together. A deadline edit or
	// task deletion may already have cleared the claim while the toast ran.
	released, err := tx.ExecContext(ctx, `DELETE FROM notification_deliveries
		WHERE dedupe_key = ? AND delivered_at = ?`, c.key, isoTime(now))
	if err != nil {
		return err
	}
	changes, err := released.RowsAffected()
	if err != nil || changes == 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO notification_delivery_failures
		(dedupe_key, task_id, rule_id, due_at, scheduled_for, attempt_count,
		 last_error, last_attempt_at, next_retry_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(dedupe_key) DO UPDATE SET
		  task_id = excluded.task_id, rule_id = excluded.rule_id, due_at = excluded.due_at,
		  scheduled_for = excluded.scheduled_for, attempt_count = excluded.attempt_count,
		  last_error = excluded.last_error, last_attempt_at = excluded.last_attempt_at,
		  next_retry_at = excluded.next_retry_at`, c.key, c.taskID, c.ruleID, c.dueAt,
		c.scheduledFor, attempts, deliveryErr.Error(), isoTime(now), retryAt)
	if err != nil {
		return err
	}
	return tx.Commit()
}

package reminder

import (
	"context"
	"crypto/rand"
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
	db                    *sql.DB
	hasLeases             bool
	hasPlatformStatusKind bool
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
	store := &Store{db: db}
	hasPlatformStatusKind, err := tableHasColumn(ctx, db, "tasks", "platform_status_kind")
	if err != nil {
		db.Close()
		return nil, err
	}
	store.hasPlatformStatusKind = hasPlatformStatusKind
	if err := store.initDeliveryLeases(ctx, readOnly); err != nil {
		db.Close()
		return nil, err
	}
	return store, nil
}

func tableHasColumn(ctx context.Context, db schemaQuerier, table, column string) (bool, error) {
	rows, err := db.QueryContext(ctx, "PRAGMA table_info("+table+")")
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notNull, pk int
		var name, dataType string
		var defaultValue sql.NullString
		if err := rows.Scan(&cid, &name, &dataType, &notNull, &defaultValue, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

func (s *Store) actionableTaskFilter() string {
	filter := "t.status = 'todo' AND t.submission_closed = 0 AND t.archived_at IS NULL"
	if s.hasPlatformStatusKind {
		filter += " AND COALESCE(t.platform_status_kind, 'unknown') NOT IN ('submitted', 'pending_review', 'reviewed', 'done')"
	}
	return filter
}

var deliveryLeaseColumns = [...]struct{ name, definition string }{
	{"status", "TEXT NOT NULL DEFAULT 'delivered'"},
	{"claim_token", "TEXT"},
	{"lease_expires_at", "TEXT"},
}

type schemaQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func missingLeaseColumns(ctx context.Context, db schemaQuerier) ([]string, error) {
	rows, err := db.QueryContext(ctx, "PRAGMA table_info(notification_deliveries)")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns := map[string]bool{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, dataType string
		var defaultValue sql.NullString
		if err := rows.Scan(&cid, &name, &dataType, &notNull, &defaultValue, &pk); err != nil {
			return nil, err
		}
		columns[name] = true
	}
	var missing []string
	for _, column := range deliveryLeaseColumns {
		if !columns[column.name] {
			missing = append(missing, column.name+" "+column.definition)
		}
	}
	return missing, rows.Err()
}

func (s *Store) initDeliveryLeases(ctx context.Context, readOnly bool) error {
	missing, err := missingLeaseColumns(ctx, s.db)
	if err != nil {
		return err
	}
	s.hasLeases = len(missing) == 0
	if s.hasLeases || readOnly {
		// Legacy previews must never alter the schema; all legacy rows are delivered.
		return nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Electron or a second companion could have migrated since the initial read.
	missing, err = missingLeaseColumns(ctx, tx)
	if err != nil {
		return err
	}
	for _, definition := range missing {
		if _, err := tx.ExecContext(ctx, "ALTER TABLE notification_deliveries ADD COLUMN "+definition); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_delivery_claimed
		ON notification_deliveries(lease_expires_at) WHERE status = 'claimed'`); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.hasLeases = true
	return nil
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
	taskID         string
	title          string
	courseName     string
	dueAt          string
	ruleID         string
	offsetMinutes  int
	delivered      bool
	claimed        bool
	leaseExpiresAt sql.NullString
	claimedFor     sql.NullString
	attemptCount   sql.NullInt64
	nextRetryAt    sql.NullString
}

func (s *Store) listRules(ctx context.Context) ([]rule, error) {
	delivered, leaseFields, leaseJoin := "d.dedupe_key IS NOT NULL", "0, NULL, NULL", ""
	if s.hasLeases {
		delivered = "d.status IS 'delivered'"
		leaseFields = "l.dedupe_key IS NOT NULL, l.lease_expires_at, l.scheduled_for"
		leaseJoin = `LEFT JOIN notification_deliveries l
		  ON l.dedupe_key = t.id || ':' || r.id || ':' || t.due_at AND l.status = 'claimed'`
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT t.id, t.title, COALESCE(c.name, ''), t.due_at, r.id, r.offset_minutes,
		       EXISTS(SELECT 1 FROM notification_deliveries d
		              WHERE d.task_id = t.id AND d.rule_id = r.id AND d.due_at = t.due_at
		                AND `+delivered+`),
		       `+leaseFields+`, f.attempt_count, f.next_retry_at
		FROM tasks t
		JOIN task_reminders r ON r.task_id = t.id AND r.enabled = 1
		LEFT JOIN courses c ON c.id = t.course_id
		`+leaseJoin+`
		LEFT JOIN notification_delivery_failures f
		  ON f.dedupe_key = t.id || ':' || r.id || ':' || t.due_at
		WHERE `+s.actionableTaskFilter()+`
		ORDER BY t.due_at ASC, r.offset_minutes DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rules []rule
	for rows.Next() {
		var r rule
		if err := rows.Scan(&r.taskID, &r.title, &r.courseName, &r.dueAt, &r.ruleID, &r.offsetMinutes,
			&r.delivered, &r.claimed, &r.leaseExpiresAt, &r.claimedFor, &r.attemptCount, &r.nextRetryAt); err != nil {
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
	err := s.db.QueryRowContext(ctx, `SELECT MIN(f.next_retry_at) FROM notification_delivery_failures f
		JOIN tasks t ON t.id = f.task_id AND t.due_at = f.due_at
		JOIN task_reminders r ON r.id = f.rule_id AND r.task_id = t.id AND r.enabled = 1
		WHERE f.next_retry_at IS NOT NULL AND `+s.actionableTaskFilter()+` AND NOT EXISTS (
		  SELECT 1 FROM notification_deliveries d WHERE d.dedupe_key = f.dedupe_key
		)`).Scan(&next)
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

const deliveryLease = time.Minute

type deliveryClaim struct {
	key              string
	token            string
	previousAttempts int
}

func (s *Store) currentSchedule(ctx context.Context, tx *sql.Tx, c candidate) (bool, error) {
	var found int
	err := tx.QueryRowContext(ctx, `
		SELECT 1 FROM tasks t JOIN task_reminders r ON r.task_id = t.id
		WHERE t.id = ? AND r.id = ? AND t.due_at = ? AND r.offset_minutes = ? AND r.enabled = 1
		  AND `+s.actionableTaskFilter(),
		c.taskID, c.ruleID, c.dueAt, c.offsetMinutes).Scan(&found)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func failureState(ctx context.Context, tx *sql.Tx, key string) (sql.NullInt64, sql.NullString, error) {
	var attempts sql.NullInt64
	var retryAt sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT attempt_count, next_retry_at
		FROM notification_delivery_failures WHERE dedupe_key = ?`, key).Scan(&attempts, &retryAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return attempts, retryAt, err
}

func (s *Store) claim(ctx context.Context, c candidate, now time.Time) (*deliveryClaim, error) {
	if !c.due.After(now) {
		return nil, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// BEGIN IMMEDIATE serializes the recheck, retry lookup and lease write.
	current, err := s.currentSchedule(ctx, tx, c)
	if err != nil || !current {
		return nil, err
	}
	attempts, retryAt, err := failureState(ctx, tx, c.key)
	if err != nil || retryBlocked(attempts, retryAt, now) {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT status, lease_expires_at FROM notification_deliveries
		WHERE dedupe_key = ? OR (task_id = ? AND rule_id = ? AND due_at = ?)`, c.key, c.taskID, c.ruleID, c.dueAt)
	if err != nil {
		return nil, err
	}
	blocked := false
	for rows.Next() {
		var status string
		var expiresAt sql.NullString
		if err := rows.Scan(&status, &expiresAt); err != nil {
			rows.Close()
			return nil, err
		}
		blocked = blocked || status != "claimed" || parseTime(expiresAt.String).After(now)
	}
	rows.Close()
	if err := rows.Err(); err != nil || blocked {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM notification_deliveries
		WHERE task_id = ? AND rule_id = ? AND due_at = ? AND dedupe_key <> ?`, c.taskID, c.ruleID, c.dueAt, c.key); err != nil {
		return nil, err
	}

	claim := &deliveryClaim{key: c.key, token: rand.Text(), previousAttempts: int(attempts.Int64)}
	_, err = tx.ExecContext(ctx, `INSERT INTO notification_deliveries
		(dedupe_key, task_id, rule_id, due_at, scheduled_for, delivered_at, status, claim_token, lease_expires_at)
		VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?, ?)
		ON CONFLICT(dedupe_key) DO UPDATE SET scheduled_for = excluded.scheduled_for,
		  delivered_at = excluded.delivered_at, claim_token = excluded.claim_token,
		  lease_expires_at = excluded.lease_expires_at`,
		c.key, c.taskID, c.ruleID, c.dueAt, c.scheduledFor, isoTime(now), claim.token, isoTime(now.Add(deliveryLease)))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return claim, nil
}

func (s *Store) confirm(ctx context.Context, claim *deliveryClaim, now time.Time) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	updated, err := tx.ExecContext(ctx, `UPDATE notification_deliveries
		SET status = 'delivered', delivered_at = ?, claim_token = NULL, lease_expires_at = NULL
		WHERE dedupe_key = ? AND claim_token = ? AND status = 'claimed'`, isoTime(now), claim.key, claim.token)
	if err != nil {
		return false, err
	}
	changes, err := updated.RowsAffected()
	if err != nil || changes != 1 {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM notification_delivery_failures WHERE dedupe_key = ?", claim.key); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) clearDeliveredFailure(ctx context.Context, c candidate) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM notification_delivery_failures WHERE dedupe_key = ?
		AND EXISTS(SELECT 1 FROM notification_deliveries
		           WHERE task_id = ? AND rule_id = ? AND due_at = ? AND status = 'delivered')`, c.key, c.taskID, c.ruleID, c.dueAt)
	return err
}

func (s *Store) exhaustFailure(ctx context.Context, failure deliveryFailure) error {
	_, err := s.db.ExecContext(ctx, `UPDATE notification_delivery_failures SET next_retry_at = NULL
		WHERE dedupe_key = ? AND next_retry_at = ?`, failure.key, failure.nextRetryAt)
	return err
}

func (s *Store) recordFailure(ctx context.Context, c candidate, claim *deliveryClaim, deliveryErr error, now time.Time) (bool, *string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, nil, err
	}
	defer tx.Rollback()

	// A previous owner cannot release a renewed lease or write its backoff.
	released, err := tx.ExecContext(ctx, `DELETE FROM notification_deliveries
		WHERE dedupe_key = ? AND claim_token = ? AND status = 'claimed'`, claim.key, claim.token)
	if err != nil {
		return false, nil, err
	}
	changes, err := released.RowsAffected()
	if err != nil || changes != 1 {
		return false, nil, err
	}
	current, err := s.currentSchedule(ctx, tx, c)
	if err != nil {
		return false, nil, err
	}
	if !current {
		return false, nil, tx.Commit()
	}
	previousAttempts, _, err := failureState(ctx, tx, claim.key)
	if err != nil {
		return false, nil, err
	}
	attempts := int(previousAttempts.Int64) + 1
	retryAt := decideRetry(attempts, c.due, now)
	_, err = tx.ExecContext(ctx, `INSERT INTO notification_delivery_failures
		(dedupe_key, task_id, rule_id, due_at, scheduled_for, attempt_count,
		 last_error, last_attempt_at, next_retry_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(dedupe_key) DO UPDATE SET
		  task_id = excluded.task_id, rule_id = excluded.rule_id, due_at = excluded.due_at,
		  scheduled_for = excluded.scheduled_for, attempt_count = excluded.attempt_count,
		  last_error = excluded.last_error, last_attempt_at = excluded.last_attempt_at,
		  next_retry_at = excluded.next_retry_at`, claim.key, c.taskID, c.ruleID, c.dueAt,
		c.scheduledFor, attempts, deliveryErr.Error(), isoTime(now), retryAt)
	if err != nil {
		return false, nil, err
	}
	if err := tx.Commit(); err != nil {
		return false, nil, err
	}
	return true, retryAt, nil
}

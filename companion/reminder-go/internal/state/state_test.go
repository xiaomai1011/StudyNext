package state

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestRecordPreservesOtherState(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "notification-system.json")
	const original = `{"version":1,"taskName":"StudyNext-DDL-test","lastDeliveryAt":"earlier","custom":{"value":99999999999999999}}`
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	next := "2026-11-22T11:00:02.000Z"
	failure := "系统通知不可用"
	err := Record(dir, Check{At: "2026-11-22T10:00:00.000Z", DeliveryError: &failure}, &Schedule{
		Registered: true, NextRunAt: &next, ScheduledFor: &next,
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatal(err)
	}
	for key, want := range map[string]string{
		"version": "1", "taskName": `"StudyNext-DDL-test"`, "lastDeliveryAt": `"earlier"`,
		"lastCheckAt": `"2026-11-22T10:00:00.000Z"`, "lastDeliveryError": `"系统通知不可用"`,
		"nextRunAt": `"2026-11-22T11:00:02.000Z"`, "scheduledFor": `"2026-11-22T11:00:02.000Z"`, "registered": "true",
	} {
		if string(got[key]) != want {
			t.Errorf("state %s = %s, want %s", key, got[key], want)
		}
	}
	var custom map[string]json.RawMessage
	if err := json.Unmarshal(got["custom"], &custom); err != nil || string(custom["value"]) != "99999999999999999" {
		t.Errorf("custom state was not preserved: %s, %v", got["custom"], err)
	}
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 {
		t.Errorf("unexpected state directory contents: %v, %v", files, err)
	}
}

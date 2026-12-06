package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

type Check struct {
	At            string
	Delivered     int
	DeliveryError *string
}

type Schedule struct {
	Registered   bool
	NextRunAt    *string
	ScheduledFor *string
	Error        *string
}

// Record merges the check into the latest state just before publishing it.
// RawMessage preserves fields owned by Electron and future versions.
func Record(dataDir string, check Check, schedule *Schedule) error {
	path := filepath.Join(dataDir, "notification-system.json")
	fields, err := read(path)
	if err != nil {
		return err
	}
	changed := map[string]any{
		"lastCheckAt":       check.At,
		"lastDeliveryError": check.DeliveryError,
	}
	if _, exists := fields["version"]; !exists {
		changed["version"] = 1
	}
	if check.Delivered > 0 {
		changed["lastDeliveryAt"] = check.At
	}
	if schedule != nil {
		changed["lastScheduleError"] = schedule.Error
		if schedule.Error == nil {
			changed["registered"] = schedule.Registered
			changed["nextRunAt"] = schedule.NextRunAt
			changed["scheduledFor"] = schedule.ScheduledFor
		}
	}
	for key, value := range changed {
		encoded, err := json.Marshal(value)
		if err != nil {
			return err
		}
		fields[key] = encoded
	}
	encoded, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return err
	}
	return replace(path, encoded)
}

func read(path string) (map[string]json.RawMessage, error) {
	fields := make(map[string]json.RawMessage)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return fields, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, fmt.Errorf("parse reminder state: %w", err)
	}
	if fields == nil {
		return nil, fmt.Errorf("reminder state must be a JSON object")
	}
	return fields, nil
}

func replace(path string, data []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), "notification-system.json.tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

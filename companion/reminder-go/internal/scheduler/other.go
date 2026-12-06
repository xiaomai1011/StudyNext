//go:build !windows

package scheduler

import (
	"context"
	"errors"
	"time"
)

func Reschedule(context.Context, string, string, []string, *time.Time) (*string, error) {
	return nil, errors.New("Windows Task Scheduler requires Windows")
}

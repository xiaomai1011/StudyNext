//go:build !windows

package toast

import (
	"context"
	"errors"
)

func (WindowsToastNotifier) Notify(context.Context, Reminder) error {
	return errors.New("Windows reminder toasts require Windows")
}

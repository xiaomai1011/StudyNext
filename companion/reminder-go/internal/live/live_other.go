//go:build !windows

package live

func AppRunning() (bool, error) { return false, nil }

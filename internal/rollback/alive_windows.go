//go:build windows

package rollback

import "os"

// FindProcess opens the process: it errors when the pid is not running.
func processAlive(pid int) bool {
	_, err := os.FindProcess(pid)
	return err == nil
}

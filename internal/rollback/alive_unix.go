//go:build !windows

package rollback

import (
	"errors"
	"syscall"
)

// processAlive: any signal error but ESRCH means the process exists — EPERM counts as
// alive, the pid is simply not ours to signal.
func processAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

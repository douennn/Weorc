package utilities

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

func GetEnvOrDefault(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

// CopyFileSync copies source over dest with the source's mode and syncs: a half-written
// file at either end of a recovery is unrecoverable.
func CopyFileSync(source, dest string) error {
	src, err := os.Open(source)
	if err != nil {
		return fmt.Errorf("open %s: %w", filepath.Base(source), err)
	}
	defer func() { _ = src.Close() }()

	info, err := src.Stat()
	if err != nil {
		return fmt.Errorf("stat %s: %w", filepath.Base(source), err)
	}
	dst, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return fmt.Errorf("create %s: %w", filepath.Base(dest), err)
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		return fmt.Errorf("copy %s: %w", filepath.Base(dest), err)
	}
	if err := dst.Sync(); err != nil {
		_ = dst.Close()
		return fmt.Errorf("sync %s: %w", filepath.Base(dest), err)
	}
	return dst.Close()
}

// SetAside moves target aside under suffix, first clearing asides an earlier attempt
// left behind; one aside is kept for forensics.
func SetAside(target, suffix string) (string, error) {
	prior, err := filepath.Glob(target + suffix + "*")
	if err != nil {
		return "", fmt.Errorf("list asides: %w", err)
	}
	for _, stale := range prior {
		if err := os.Remove(stale); err != nil {
			return "", fmt.Errorf("remove prior aside: %w", err)
		}
	}
	aside := target + suffix + UTCStamp()
	if err := os.Rename(target, aside); err != nil {
		return "", fmt.Errorf("set aside %s: %w", filepath.Base(target), err)
	}
	return aside, nil
}

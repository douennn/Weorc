package version

import (
	"os"
	"strings"
	"testing"
)

// The three version carriers — this generated constant, build/config.yml and
// frontend/package.json — must agree: a bump that skips task common:version:sync ships three different versions, no CI to catch it.
func TestVersionCopiesAgree(t *testing.T) {
	config, err := os.ReadFile("../../build/config.yml")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(config), `  version: "`+Version+`"`) {
		t.Errorf("build/config.yml info.version does not match version.go (%q) — run task common:version:sync", Version)
	}

	pkg, err := os.ReadFile("../../frontend/package.json")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(pkg), `"version": "`+Version+`"`) {
		t.Errorf("frontend/package.json does not match version.go (%q) — run task common:version:sync", Version)
	}
}

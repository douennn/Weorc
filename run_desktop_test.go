//go:build !server

package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/repository"
	"github.com/douennn/weorc/internal/updatecheck"
	"github.com/douennn/weorc/internal/version"
	"github.com/wailsapp/wails/v3/pkg/application"
)

func testLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func newTestRepo(t *testing.T) *repository.Repository {
	t.Helper()
	db, err := database.NewDatabase(context.Background(), testLogger(), ":memory:")
	if err != nil {
		t.Fatalf("NewDatabase: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return repository.New(db, testLogger())
}

// TestSingleInstanceID pins the single-instance key: stable for one
// database, distinct across databases (the side-by-side dev/e2e posture),
// and always a name the Linux D-Bus lock will accept. wails rejects an
// invalid UniqueID fatally inside New(), so a malformed key is a startup
// crash, not a degraded feature — hence the rules are asserted here, where
// singleInstanceID() is the only thing that can break them.
func TestSingleInstanceID(t *testing.T) {
	t.Run("the same database path derives the same key", func(t *testing.T) {
		t.Setenv("DB_PATH", "/tmp/weorc-id-a.db")
		if got, want := singleInstanceID(), singleInstanceID(); got != want {
			t.Fatalf("singleInstanceID() = %q then %q, want equal", got, want)
		}
	})

	t.Run("distinct database paths derive distinct keys", func(t *testing.T) {
		t.Setenv("DB_PATH", "/tmp/weorc-id-a.db")
		first := singleInstanceID()
		t.Setenv("DB_PATH", "/tmp/weorc-id-b.db")
		if second := singleInstanceID(); first == second {
			t.Fatalf("distinct DB_PATHs share one key %q", first)
		}
	})

	t.Run("the key satisfies the D-Bus element rules", func(t *testing.T) {
		t.Setenv("DB_PATH", "/tmp/weorc-id-a.db")
		id := singleInstanceID()
		if !strings.HasPrefix(id, "io.github.douennn.weorc.db-") {
			t.Fatalf("key %q lost its app prefix", id)
		}
		for _, elem := range strings.Split(id, ".") {
			if elem == "" {
				t.Fatalf("key %q has an empty element", id)
			}
			if elem[0] >= '0' && elem[0] <= '9' {
				t.Fatalf("key %q has an element starting with a digit: %q", id, elem)
			}
			for _, r := range elem {
				switch {
				case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z',
					r >= '0' && r <= '9', r == '_', r == '-':
				default:
					t.Fatalf("key %q has element %q with illegal rune %q", id, elem, r)
				}
			}
		}
	})
}

// TestLoadGeometry pins the restore path's data half: no frame and a
// corrupt frame are both "no frame at all" — geometry never blocks
// startup — while a valid row is the frame, field for field.
func TestLoadGeometry(t *testing.T) {
	t.Run("a fresh database has no frame", func(t *testing.T) {
		repo := newTestRepo(t)
		if g := loadGeometry(testLogger(), repo); g != nil {
			t.Fatalf("loadGeometry = %+v, want nil", g)
		}
	})

	t.Run("a corrupt row is no frame", func(t *testing.T) {
		repo := newTestRepo(t)
		if err := repo.SetSetting(context.Background(), geometryKey, "{not json"); err != nil {
			t.Fatalf("SetSetting: %v", err)
		}
		if g := loadGeometry(testLogger(), repo); g != nil {
			t.Fatalf("loadGeometry = %+v, want nil on corrupt row", g)
		}
	})

	t.Run("a valid row is the frame", func(t *testing.T) {
		repo := newTestRepo(t)
		raw := `{"x":10,"y":20,"width":800,"height":600,"maximised":true}`
		if err := repo.SetSetting(context.Background(), geometryKey, raw); err != nil {
			t.Fatalf("SetSetting: %v", err)
		}
		g := loadGeometry(testLogger(), repo)
		if g == nil {
			t.Fatal("loadGeometry = nil, want the stored frame")
		}
		if g.X != 10 || g.Y != 20 || g.Width != 800 || g.Height != 600 || !g.Maximised {
			t.Fatalf("loadGeometry = %+v, want the stored frame", g)
		}
	})
}

// TestSaveGeometryDeadWindowGuard pins the zero-size skip: a window whose
// getters already read zero (never run, or torn down) must not overwrite
// the frame a live attempt saved. The getters are zero-safe without a
// platform impl, so this half of the quit chain runs with no display —
// the live-getter half is the manual smoke's, per the strategy decision.
func TestSaveGeometryDeadWindowGuard(t *testing.T) {
	repo := newTestRepo(t)
	saved := `{"x":10,"y":20,"width":800,"height":600,"maximised":false}`
	if err := repo.SetSetting(context.Background(), geometryKey, saved); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}

	window := application.NewWindow(application.WebviewWindowOptions{Name: "main"})
	if w, h := window.Width(), window.Height(); w != 0 || h != 0 {
		t.Fatalf("getters = (%d,%d), want (0,0) for a window with no platform impl", w, h)
	}

	saveGeometry(testLogger(), repo, window)

	raw, found, err := repo.GetSetting(context.Background(), geometryKey)
	if err != nil || !found {
		t.Fatalf("GetSetting = (found %v, err %v), want the pre-saved frame", found, err)
	}
	if raw != saved {
		t.Fatalf("dead-window saveGeometry wrote %q, want the frame untouched: %q", raw, saved)
	}
}

// handoffScript drives both processes of the single-instance handoff under
// one session bus with no display: the first instance claims the D-Bus name
// and reports readiness through a marker file, the second must notify it and
// exit 42 (the ExitCode contract), and the first must fire its callback.
// Every early-exit path kills the first instance, so the script never leaks
// a holder of the name.
const handoffScript = `
BIN="$1"
DIR="$2"
env -u WAYLAND_DISPLAY -u DISPLAY -u XDG_SESSION_TYPE \
    WEORC_HANDOFF_HELPER=first WEORC_HANDOFF_MARKER="$DIR/first.ready" \
    "$BIN" -test.run='^TestHandoffHelperProcess$' > "$DIR/first.log" 2>&1 &
FIRST=$!
i=0
while [ ! -f "$DIR/first.ready" ]; do
    i=$((i + 1))
    if [ "$i" -gt 100 ]; then
        echo "first instance never claimed the name"
        cat "$DIR/first.log"
        kill "$FIRST" 2>/dev/null
        exit 9
    fi
    sleep 0.1
done
env -u WAYLAND_DISPLAY -u DISPLAY -u XDG_SESSION_TYPE \
    WEORC_HANDOFF_HELPER=second \
    "$BIN" -test.run='^TestHandoffHelperProcess$' > "$DIR/second.log" 2>&1
SECOND_EXIT=$?
i=0
while ! grep -q CALLBACK_FIRED "$DIR/first.log" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -gt 50 ]; then
        echo "first instance never received the callback"
        cat "$DIR/first.log"
        kill "$FIRST" 2>/dev/null
        exit 8
    fi
    sleep 0.1
done
kill "$FIRST" 2>/dev/null
wait "$FIRST" 2>/dev/null
echo "SECOND_EXIT=$SECOND_EXIT"
if [ "$SECOND_EXIT" -ne 42 ]; then
    echo "second instance exit code wrong"
    cat "$DIR/second.log"
    exit 7
fi
echo HANDOFF_OK
`

// TestSingleInstanceHandoff proves the two-process handoff end to end with
// no display: application.New alone (never Run) claims the name, hands off,
// and fires OnSecondInstanceLaunch — the window-focus half stays the manual
// smoke's, per the window-behavior strategy. Skips without dbus-run-session
// rather than failing: an environment-gated test, same posture as any test
// needing a facility the machine may lack.
func TestSingleInstanceHandoff(t *testing.T) {
	dbusRun, err := exec.LookPath("dbus-run-session")
	if err != nil {
		t.Skip("dbus-run-session not installed")
	}
	bin, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "handoff.sh")
	if err := os.WriteFile(script, []byte(handoffScript), 0o755); err != nil {
		t.Fatalf("write script: %v", err)
	}

	cmd := exec.Command(dbusRun, "--", "sh", script, bin, dir)
	// No display for either instance: the handoff must not need one.
	cmd.Env = func() []string {
		var env []string
		for _, kv := range os.Environ() {
			if strings.HasPrefix(kv, "WAYLAND_DISPLAY=") || strings.HasPrefix(kv, "DISPLAY=") ||
				strings.HasPrefix(kv, "XDG_SESSION_TYPE=") {
				continue
			}
			env = append(env, kv)
		}
		return env
	}()
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("handoff failed: %v\n%s", err, out)
	}
	if !strings.Contains(string(out), "HANDOFF_OK") {
		t.Fatalf("handoff script did not report success:\n%s", out)
	}
}

// TestHandoffHelperProcess is half of TestSingleInstanceHandoff's re-exec
// pattern: spawned with WEORC_HANDOFF_HELPER set, it runs application.New
// with the single-instance options — first claims the name and holds, second
// must exit 42 from inside New() (an unreachable Fatalf is the broken-handoff
// case). Skips in the ordinary suite run.
func TestHandoffHelperProcess(t *testing.T) {
	mode := os.Getenv("WEORC_HANDOFF_HELPER")
	if mode == "" {
		t.Skip("helper process; spawned by TestSingleInstanceHandoff")
	}

	application.New(application.Options{
		Name: "WeorcHandoffTest",
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "io.github.douennn.weorc.handofftest",
			ExitCode: 42,
			OnSecondInstanceLaunch: func(application.SecondInstanceData) {
				fmt.Println("CALLBACK_FIRED")
			},
		},
	})

	switch mode {
	case "first":
		if err := os.WriteFile(os.Getenv("WEORC_HANDOFF_MARKER"), []byte("ready"), 0o644); err != nil {
			t.Fatalf("marker: %v", err)
		}
		select {}
	default:
		t.Fatalf("second instance survived New() — handoff broken")
	}
}

// TestConfigureUpdater pins the updater wiring: a valid config attaches
// (the running version behind the check, the re-check listener
// registered) and reports checks live — application.New alone, never
// Run, the same posture as the handoff test above.
func TestConfigureUpdater(t *testing.T) {
	app := application.New(application.Options{Name: "weorc-updater-test"})
	repo := newTestRepo(t)

	if !configureUpdater(testLogger(), app, repo) {
		t.Fatal("configureUpdater refused a valid config")
	}
	if got := app.Updater.CurrentVersion(); got != version.Version {
		t.Errorf("CurrentVersion = %q, want %q", got, version.Version)
	}
}

// TestRunUpdateCheckUnconfigured: the launch path must never panic —
// against an unconfigured updater the check fails, logs, and returns.
func TestRunUpdateCheckUnconfigured(t *testing.T) {
	app := application.New(application.Options{Name: "weorc-updater-test"})

	runUpdateCheck(testLogger(), app, newTestRepo(t))
}

// TestAutoInstallEnabled pins the consent default: absent — or anything
// but SetAutoUpdate's own "true" — keeps the ask-first path, so a fresh
// or corrupt settings row can never switch the launch check to silent
// installs.
func TestAutoInstallEnabled(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()

	if autoInstallEnabled(ctx, repo) {
		t.Error("absent setting must default to ask-first")
	}
	for _, raw := range []string{"false", "garbage", ""} {
		if err := repo.SetSetting(ctx, updatecheck.AutoSettingKey, raw); err != nil {
			t.Fatalf("SetSetting(%q): %v", raw, err)
		}
		if autoInstallEnabled(ctx, repo) {
			t.Errorf("value %q must not enable silent installs", raw)
		}
	}
	if err := repo.SetSetting(ctx, updatecheck.AutoSettingKey, "true"); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	if !autoInstallEnabled(ctx, repo) {
		t.Error(`"true" must enable silent installs`)
	}
}

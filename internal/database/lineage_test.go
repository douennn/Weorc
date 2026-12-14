package database

import (
	"context"
	"database/sql"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

var updateLineages = flag.Bool("update", false, "rewrite testdata/lineages snapshots from the current migration chain")

// A lineage snapshot is the schema and seeded defaults a release shipped, plus the goose
// version rows its installs carry. The gate upgrades each snapshot to head and requires
// it to become indistinguishable from a fresh install — a renumbered, edited, or missed
// migration shows up here instead of in the field. A release that ships adds its spec and
// regenerates with -update; snapshots of releases whose files are gone are added by hand.
var lineageSpecs = []struct {
	name string
	upTo int64
}{
	{name: "v0.0.3", upTo: 2},
	{name: "v0.0.4", upTo: 3},
}

func TestLineageParity(t *testing.T) {
	if *updateLineages {
		writeLineageSnapshots(t)
	}

	snapshots, err := filepath.Glob(filepath.Join("testdata", "lineages", "*.sql"))
	if err != nil {
		t.Fatalf("glob lineages: %v", err)
	}
	if len(snapshots) == 0 {
		t.Fatal("no lineage snapshots — run: go test ./internal/database -run TestLineageParity -update")
	}

	fresh, err := NewDatabase(context.Background(), newTestLogger(), filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatalf("fresh install: %v", err)
	}
	t.Cleanup(func() { _ = fresh.Close() })
	want := logicalDump(t, fresh)

	for _, snapshot := range snapshots {
		name := strings.TrimSuffix(filepath.Base(snapshot), ".sql")
		t.Run(name, func(t *testing.T) {
			path := loadLineage(t, snapshot)
			upgraded, err := NewDatabase(context.Background(), newTestLogger(), path)
			if err != nil {
				t.Fatalf("upgrade the lineage: %v", err)
			}
			t.Cleanup(func() { _ = upgraded.Close() })

			got := logicalDump(t, upgraded)
			for _, line := range diffLines(want, got) {
				t.Errorf("missing after upgrade: %s", line)
			}
			for _, line := range diffLines(got, want) {
				t.Errorf("absent in a fresh install: %s", line)
			}
		})
	}
}

// writeLineageSnapshots rebuilds each spec's database the way that release built it —
// its own migration files, applied in order — and dumps the result.
func writeLineageSnapshots(t *testing.T) {
	t.Helper()
	dir := filepath.Join("testdata", "lineages")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("create lineages dir: %v", err)
	}
	for _, spec := range lineageSpecs {
		db := buildChain(t, spec.upTo)
		dump := logicalDump(t, db)
		if err := db.Close(); err != nil {
			t.Fatalf("close chain db: %v", err)
		}

		var b strings.Builder
		fmt.Fprintf(&b, "-- weorc lineage %s: schema and seeded defaults as shipped.\n", spec.name)
		fmt.Fprintf(&b, "-- versions: %s\n", versionList(spec.upTo))
		b.WriteString(strings.Join(dump, ";\n"))
		b.WriteString(";\n")

		path := filepath.Join(dir, spec.name+".sql")
		if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
		t.Logf("wrote %s (%d statements)", path, len(dump))
	}
}

// buildChain applies every migration file up to and including version upTo, the schema a
// database recorded at that version carries.
func buildChain(t *testing.T, upTo int64) *sql.DB {
	t.Helper()
	entries, err := fs.Glob(migrationsFS, "migrations/*.sql")
	if err != nil {
		t.Fatalf("glob migrations: %v", err)
	}
	type file struct {
		version int64
		path    string
	}
	var files []file
	for _, entry := range entries {
		version, err := goose.NumericComponent(filepath.Base(entry))
		if err != nil {
			t.Fatalf("parse version of %s: %v", entry, err)
		}
		if version <= upTo {
			files = append(files, file{version: version, path: entry})
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].version < files[j].version })
	if len(files) == 0 || files[len(files)-1].version != upTo {
		t.Fatalf("no migration file for version %d", upTo)
	}

	db, err := sql.Open(sqliteDriverName, buildDSN(filepath.Join(t.TempDir(), "chain.db")))
	if err != nil {
		t.Fatalf("open chain db: %v", err)
	}
	for _, f := range files {
		raw, err := migrationsFS.ReadFile(f.path)
		if err != nil {
			t.Fatalf("read %s: %v", f.path, err)
		}
		up := extractSection(string(raw), "-- +goose Up")
		if strings.TrimSpace(up) == "" {
			t.Fatalf("empty Up section in %s", f.path)
		}
		if _, err := db.Exec(up); err != nil {
			t.Fatalf("apply %s: %v", f.path, err)
		}
	}
	return db
}

// loadLineage builds a database from a snapshot and records the version rows the release
// left behind, so the upgrade runs exactly as it does for that install.
func loadLineage(t *testing.T, snapshot string) string {
	t.Helper()
	body, err := os.ReadFile(snapshot)
	if err != nil {
		t.Fatalf("read %s: %v", snapshot, err)
	}
	versions, ok := lineageVersions(string(body))
	if !ok {
		t.Fatalf("%s: missing -- versions: header", snapshot)
	}

	path := filepath.Join(t.TempDir(), "lineage.db")
	db, err := sql.Open(sqliteDriverName, buildDSN(path))
	if err != nil {
		t.Fatalf("open lineage db: %v", err)
	}
	if _, err := db.Exec(string(body)); err != nil {
		_ = db.Close()
		t.Fatalf("load %s: %v", filepath.Base(snapshot), err)
	}
	if _, err := db.Exec(`CREATE TABLE goose_db_version (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		version_id INTEGER NOT NULL,
		is_applied INTEGER NOT NULL,
		tstamp TIMESTAMP DEFAULT (datetime('now')))`); err != nil {
		_ = db.Close()
		t.Fatalf("version table: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO goose_db_version (version_id, is_applied) VALUES ` + versions); err != nil {
		_ = db.Close()
		t.Fatalf("version rows: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close lineage db: %v", err)
	}
	return path
}

func lineageVersions(body string) (string, bool) {
	for _, line := range strings.Split(body, "\n") {
		rest, ok := strings.CutPrefix(strings.TrimSpace(line), "-- versions:")
		if !ok {
			continue
		}
		var values []string
		for _, v := range strings.Split(rest, ",") {
			values = append(values, fmt.Sprintf("(%s, 1)", strings.TrimSpace(v)))
		}
		return strings.Join(values, ", "), true
	}
	return "", false
}

// logicalDump is a database's schema and seeded rows in canonical form: comments and
// whitespace leave the DDL (releases edited committed migration files, so sqlite_master
// stores different comment text per install vintage), runtime timestamps leave the rows.
func logicalDump(t *testing.T, db *sql.DB) []string {
	t.Helper()
	rows, err := db.Query(`SELECT type, name, sql FROM sqlite_master
WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name <> 'goose_db_version'
ORDER BY rowid`)
	if err != nil {
		t.Fatalf("sqlite_master: %v", err)
	}
	defer rows.Close()

	var lines []string
	var tables []string
	for rows.Next() {
		var typ, name, stmt string
		if err := rows.Scan(&typ, &name, &stmt); err != nil {
			t.Fatalf("scan sqlite_master: %v", err)
		}
		lines = append(lines, normalizeSQL(stmt))
		if typ == "table" {
			tables = append(tables, name)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate sqlite_master: %v", err)
	}
	for _, table := range tables {
		lines = append(lines, dumpRows(t, db, table)...)
	}
	return lines
}

func dumpRows(t *testing.T, db *sql.DB, table string) []string {
	t.Helper()
	info, err := db.Query(fmt.Sprintf("PRAGMA table_info(%q)", table))
	if err != nil {
		t.Fatalf("pragma %s: %v", table, err)
	}
	var cols []string
	for info.Next() {
		var cid, notnull, pk int
		var name, ctype string
		var dflt sql.NullString
		if err := info.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = info.Close()
			t.Fatalf("scan pragma %s: %v", table, err)
		}
		if name == "created_at" || name == "updated_at" {
			continue
		}
		cols = append(cols, name)
	}
	if err := info.Close(); err != nil {
		t.Fatalf("close pragma %s: %v", table, err)
	}

	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i] = fmt.Sprintf("%q", c)
	}
	rows, err := db.Query(fmt.Sprintf("SELECT %s FROM %q ORDER BY rowid",
		strings.Join(quoted, ", "), table))
	if err != nil {
		t.Fatalf("select %s: %v", table, err)
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		vals := make([]any, len(cols))
		dest := make([]any, len(cols))
		for i := range vals {
			dest[i] = &vals[i]
		}
		if err := rows.Scan(dest...); err != nil {
			t.Fatalf("scan %s: %v", table, err)
		}
		lits := make([]string, len(vals))
		for i, v := range vals {
			lits[i] = sqlLiteral(v)
		}
		out = append(out, fmt.Sprintf("INSERT INTO %q (%s) VALUES (%s)",
			table, strings.Join(quoted, ", "), strings.Join(lits, ", ")))
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate %s: %v", table, err)
	}
	return out
}

func normalizeSQL(s string) string {
	return strings.Join(strings.Fields(stripSQLComments(s)), " ")
}

// stripSQLComments removes -- line comments outside string literals, keeping the
// statement text sqlite_master stores comparable across install vintages.
func stripSQLComments(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	inString := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case inString:
			b.WriteByte(c)
			if c != '\'' {
				continue
			}
			if i+1 < len(s) && s[i+1] == '\'' {
				i++
				b.WriteByte('\'')
				continue
			}
			inString = false
		case c == '\'':
			inString = true
			b.WriteByte(c)
		case c == '-' && i+1 < len(s) && s[i+1] == '-':
			for i < len(s) && s[i] != '\n' {
				i++
			}
			b.WriteByte(' ')
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

func sqlLiteral(v any) string {
	switch x := v.(type) {
	case nil:
		return "NULL"
	case int64:
		return fmt.Sprintf("%d", x)
	case float64:
		return fmt.Sprintf("%v", x)
	case []byte:
		return quoteSQL(string(x))
	case string:
		return quoteSQL(x)
	default:
		return quoteSQL(fmt.Sprintf("%v", x))
	}
}

func quoteSQL(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func diffLines(want, got []string) []string {
	gotSet := make(map[string]bool, len(got))
	for _, line := range got {
		gotSet[line] = true
	}
	wantSet := make(map[string]bool, len(want))
	var missing []string
	for _, line := range want {
		wantSet[line] = true
		if !gotSet[line] {
			missing = append(missing, line)
		}
	}
	var extra []string
	for _, line := range got {
		if !wantSet[line] {
			extra = append(extra, line)
		}
	}
	sort.Strings(missing)
	sort.Strings(extra)
	return missing
}

func versionList(upTo int64) string {
	var values []string
	for v := int64(0); v <= upTo; v++ {
		values = append(values, fmt.Sprintf("%d", v))
	}
	return strings.Join(values, ",")
}

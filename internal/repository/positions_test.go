package repository

import (
	"math/big"
	"testing"
)

func TestBottomPositionKeepsWidthAndSteps(t *testing.T) {
	t.Run("first sibling", func(t *testing.T) {
		expectBottomPosition(t, "", "0000000010")
	})
	t.Run("after step", func(t *testing.T) {
		expectBottomPosition(t, "0000000020", "0000000030")
	})
	t.Run("after fraction", func(t *testing.T) {
		expectBottomPosition(t, "0000000011.25", "0000000021")
	})
}

func expectBottomPosition(t *testing.T, last, want string) {
	t.Helper()
	got, err := bottomPosition(last)
	if err != nil {
		t.Fatalf("bottomPosition(%q): %v", last, err)
	}
	if got != want {
		t.Fatalf("want %q, got %q", want, got)
	}
}

// TestParsePositionRefusesMalformed pins the position-key guard:
// big.Rat alone accepts "1/3" and "-5" — the locked format is a 10-digit
// zero-padded integer part plus an optional fraction, and move keys are
// client-supplied.
func TestParsePositionRefusesMalformed(t *testing.T) {
	t.Run("a fraction like 1/3 is refused", func(t *testing.T) {
		if _, err := parsePosition("1/3"); err == nil {
			t.Fatal("1/3 must be refused")
		}
	})

	t.Run("a negative key is refused", func(t *testing.T) {
		if _, err := parsePosition("-5"); err == nil {
			t.Fatal("-5 must be refused")
		}
	})

	t.Run("an unpadded integer part is refused", func(t *testing.T) {
		if _, err := parsePosition("12.5"); err == nil {
			t.Fatal("12.5 must be refused — zero padding is part of the format")
		}
	})

	t.Run("a dangling fraction dot is refused", func(t *testing.T) {
		if _, err := parsePosition("0000000012."); err == nil {
			t.Fatal("0000000012. must be refused")
		}
	})

	t.Run("non-numeric text is refused", func(t *testing.T) {
		if _, err := parsePosition("abc"); err == nil {
			t.Fatal("abc must be refused")
		}
	})

	t.Run("an overlong integer part is refused", func(t *testing.T) {
		if _, err := parsePosition("00000001234.5"); err == nil {
			t.Fatal("00000001234.5 must be refused — the integer part is 10 digits")
		}
	})

	t.Run("locked-format keys are accepted", func(t *testing.T) {
		if _, err := parsePosition("0000000010"); err != nil {
			t.Fatalf("0000000010: %v", err)
		}
		if _, err := parsePosition("0000000012.5"); err != nil {
			t.Fatalf("0000000012.5: %v", err)
		}
		if _, err := parsePosition("0000000000.0000000000000001"); err != nil {
			t.Fatalf("0000000000.0000000000000001: %v", err)
		}
	})
}

// formatPos and the dyadic-depth cap are back for midpoint insertion
// (create's before_id): every insert halves an existing gap, so the key
// math has exactly one home — the repository. The depth cap is the format
// guard create refuses on; TestCreateBeforeExhaustsTheGapRatherThanAnInvalidKey
// exercises that refusal end to end.
func TestFormatPosRendersLockedDyadicKeys(t *testing.T) {
	t.Run("an integer midpoint keeps the 10-digit width", func(t *testing.T) {
		got, err := formatPos(new(big.Rat).SetFrac(big.NewInt(15), big.NewInt(1)))
		if err != nil {
			t.Fatalf("formatPos: %v", err)
		}
		if got != "0000000015" {
			t.Fatalf("got %q, want 0000000015", got)
		}
	})

	t.Run("a fractional midpoint renders minimally", func(t *testing.T) {
		got, err := formatPos(big.NewRat(45, 4)) // 11.25
		if err != nil {
			t.Fatalf("formatPos: %v", err)
		}
		if got != "0000000011.25" {
			t.Fatalf("got %q, want 0000000011.25", got)
		}
	})

	t.Run("every rendered key passes the locked format", func(t *testing.T) {
		for _, rat := range []*big.Rat{big.NewRat(5, 1), big.NewRat(15, 1), big.NewRat(45, 4), big.NewRat(1, 8)} {
			got, err := formatPos(rat)
			if err != nil {
				t.Fatalf("formatPos(%s): %v", rat, err)
			}
			if _, err := parsePosition(got); err != nil {
				t.Fatalf("formatPos(%s) = %q is outside the locked format: %v", rat, got, err)
			}
		}
	})

	t.Run("a non-dyadic denominator is refused", func(t *testing.T) {
		if _, err := formatPos(big.NewRat(1, 3)); err == nil {
			t.Fatal("1/3 must be refused — only halves divide exactly")
		}
	})

	t.Run("a fraction deeper than the cap is refused", func(t *testing.T) {
		tooDeep := new(big.Rat).SetFrac(big.NewInt(1), new(big.Int).Lsh(big.NewInt(1), 61))
		if _, err := formatPos(tooDeep); err == nil {
			t.Fatal("a 61-bit fraction must be refused by the depth cap")
		}
	})
}

func TestMidpointBetween(t *testing.T) {
	cases := []struct {
		prev, next, want string
	}{
		{"", "0000000010", "0000000005"},           // first slot: half up from the floor
		{"0000000010", "0000000020", "0000000015"}, // adjacent integer keys
		{"0000000010", "0000000012.5", "0000000011.25"},
		{"0000000005", "0000000010", "0000000007.5"}, // a gap from an earlier insert
	}
	for _, c := range cases {
		got, err := midpointBetween(c.prev, c.next)
		if err != nil {
			t.Fatalf("midpointBetween(%q, %q): %v", c.prev, c.next, err)
		}
		if got != c.want {
			t.Fatalf("midpointBetween(%q, %q) = %q, want %q", c.prev, c.next, got, c.want)
		}
		// Byte order is the schema contract: strictly between its neighbours.
		if c.prev != "" && (got <= c.prev || got >= c.next) {
			t.Fatalf("%q is not strictly between %q and %q", got, c.prev, c.next)
		}
	}

	t.Run("a malformed neighbour is refused", func(t *testing.T) {
		if _, err := midpointBetween("1/3", "0000000010"); err == nil {
			t.Fatal("a non-key neighbour must be refused")
		}
	})
}

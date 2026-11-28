package repository

import (
	"fmt"
	"math/big"
	"regexp"
	"strings"
)

// Position keys are lexicographic strings: a zero-padded 10-digit integer
// part plus an optional fraction ("0000000010", "0000000012.5"). Explicit
// fractional keys arrive through move (undo replay sends the API's own
// keys) and through create's insertion point (before_id takes the midpoint
// in front of a sibling); bottom placement (create, bare move) takes the
// integer step — byte-order sorting holds either way. The gap-dividing
// machinery (formatPos, the dyadic-depth cap) was deleted as dead code and
// restored for the midpoint-insert gesture: every insert halves an existing
// gap, so positions stay renumber-free forever.

const (
	positionWidth = 10
	// positionFloor is the key below the first sibling — the slot a
	// midpoint falls into when the insertion point is first among its
	// siblings (half of its key, counting up from nothing).
	positionFloor = "0000000000"
	// dyadicLength caps the fraction a midpoint chain can need. 60 decimal
	// digits is ~199 halvings of one gap — unreachable by hand; it is a
	// format guard, not a limit (create refuses rather than emit an
	// invalid key when it trips).
	dyadicLength = 60
)

// Position keys are client-supplied and untrusted — big.Rat alone would
// accept "1/3" or "-5". The 60-digit fraction cap traces to the
// dyadicLength depth limit above.
var positionKeyRE = regexp.MustCompile(`^\d{10}(\.\d{1,60})?$`)

// parsePosition reads the position key exactly (big.Rat handles the zero
// padding transparently), refusing anything outside the locked format.
func parsePosition(s string) (*big.Rat, error) {
	if !positionKeyRE.MatchString(s) {
		return nil, fmt.Errorf("invalid position %q", s)
	}
	rat, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil, fmt.Errorf("invalid position %q", s)
	}
	return rat, nil
}

// formatPos renders an exact dyadic rational in the locked format: a
// 10-digit zero-padded integer part and a minimal fraction. A non-dyadic
// denominator or a fraction deeper than dyadicLength is an error — the
// caller refuses the write instead of producing a key the format would
// reject.
func formatPos(rat *big.Rat) (string, error) {
	denom := new(big.Int).Set(rat.Denom())
	fracDigits := 0
	final := denom
	for final.Bit(0) == 0 { // even -> a factor 2 remains
		final.Rsh(final, 1)
		fracDigits++
	}
	if !final.IsInt64() || final.Int64() != 1 {
		return "", fmt.Errorf("position denominator is not a power of two")
	}
	if fracDigits > dyadicLength {
		return "", fmt.Errorf("position fraction too deep (>%d inserts into one gap)", dyadicLength)
	}

	text := rat.FloatString(fracDigits)
	intText, fracPart, _ := strings.Cut(text, ".")
	intDigits := new(big.Int)
	intDigits.SetString(intText, 10)
	return fmt.Sprintf("%0*d", positionWidth, intDigits) + strings.TrimSuffix("."+strings.TrimRight(fracPart, "0"), "."), nil
}

// midpointBetween returns the key between two sibling positions; an empty
// prev means the new key goes before next — the first slot of a parent,
// halfway up from the floor.
func midpointBetween(prev, next string) (string, error) {
	if prev == "" {
		prev = positionFloor
	}
	a, err := parsePosition(prev)
	if err != nil {
		return "", err
	}
	b, err := parsePosition(next)
	if err != nil {
		return "", err
	}
	mid := new(big.Rat).Add(a, b)
	mid.Quo(mid, big.NewRat(2, 1))
	return formatPos(mid)
}

// bottomPosition appends after every sibling; the integer step keeps the
// zero-padded width and stays clear of fractional keys.
func bottomPosition(last string) (string, error) {
	if last == "" {
		return fmt.Sprintf("%0*d", positionWidth, 10), nil
	}
	lastRat, err := parsePosition(last)
	if err != nil {
		return "", err
	}
	// Integer part via big.Int division (positions are positive).
	intPart := new(big.Int).Quo(lastRat.Num(), lastRat.Denom())
	intPart.Add(intPart, big.NewInt(10))
	return fmt.Sprintf("%0*d", positionWidth, intPart), nil
}

package repository

import (
	"fmt"
	"math/big"
	"regexp"
	"strings"
)

// Position keys are lexicographic (zero-padded 10-digit integer plus optional
// fraction — byte-order holds); every insert halves a gap, so renumber-free.

const (
	positionWidth = 10
	// positionFloor is the key below the first sibling — the slot a midpoint
	// falls into when it leads its siblings (half its key, up from nothing).
	positionFloor = "0000000000"
	// dyadicLength: 60 digits is ~199 halvings of one gap — unreachable by hand,
	// a format guard not a limit (create refuses rather than emit an invalid key).
	dyadicLength = 60
)

// Position keys are client-supplied and untrusted — big.Rat alone would accept
// "1/3" or "-5"; the fraction cap traces to the dyadicLength depth limit above.
var positionKeyRE = regexp.MustCompile(`^\d{10}(\.\d{1,60})?$`)

// parsePosition reads the position key exactly (big.Rat handles the zero
// padding transparently), refusing anything outside the format.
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

// formatPos renders an exact dyadic rational in the format; a non-dyadic denominator
// or deeper fraction errors — the caller refuses the write rather than emit an invalid key.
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

// midpointBetween returns the key between two siblings; an empty prev means the new
// key goes before next — the first slot of a parent, halfway up from the floor.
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

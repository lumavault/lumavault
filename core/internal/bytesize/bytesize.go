// Package bytesize parses human-readable byte sizes such as 500GB or 200GiB.
package bytesize

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Parse reads a size such as 500GB, 1.5TB or 200GiB. GB is 10^9 bytes and GiB is 2^30.
func Parse(v string) (uint64, error) {
	v = strings.TrimSpace(v)
	i := strings.IndexFunc(v, func(r rune) bool { return (r < '0' || r > '9') && r != '.' })
	if i < 0 {
		i = len(v)
	}
	unit, ok := units[strings.ToUpper(strings.TrimSpace(v[i:]))]
	if !ok {
		return 0, fmt.Errorf("invalid size %q: unknown unit", v)
	}
	n, err := strconv.ParseFloat(v[:i], 64)
	if err != nil {
		return 0, fmt.Errorf("invalid size %q", v)
	}
	bytes := n * unit
	if bytes >= math.MaxUint64 {
		return 0, fmt.Errorf("invalid size %q: too large", v)
	}
	return uint64(bytes), nil
}

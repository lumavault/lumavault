package main

import "testing"

func TestParseByteSize(t *testing.T) {
	sizes := map[string]uint64{
		"500GB":  500e9,
		"1.5TB":  1.5e12,
		"200GiB": 200 << 30,
		"10 mb":  10e6,
		"4096":   4096,
		"0":      0,
	}
	for in, want := range sizes {
		got, err := parseByteSize(in)
		if err != nil || got != want {
			t.Errorf("parseByteSize(%q) = %d, %v; want %d", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "lots", "5PB", "-1GB", "1.2.3GB"} {
		if _, err := parseByteSize(bad); err == nil {
			t.Errorf("parseByteSize(%q) accepted", bad)
		}
	}
}

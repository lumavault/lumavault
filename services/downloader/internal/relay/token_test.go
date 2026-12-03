package relay

import (
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"
)

const vectorsPath = "../../../../sdk/testdata/relay-ticket-vectors.json"

type vectors struct {
	Secret string `json:"secret"`
	Now    int64  `json:"now"`
	Valid  []struct {
		Name   string `json:"name"`
		Token  string `json:"token"`
		Claims claims `json:"claims"`
	} `json:"valid"`
	Invalid []struct {
		Name  string `json:"name"`
		Token string `json:"token"`
		Error string `json:"error"`
	} `json:"invalid"`
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestVerifyMatchesSharedVectors(t *testing.T) {
	vs := loadVectors(t)
	v, err := newVerifier([]byte(vs.Secret), func() time.Time { return time.Unix(vs.Now, 0) })
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range vs.Valid {
		got, err := v.verify(c.Token)
		if err != nil || got != c.Claims {
			t.Errorf("%s: got %+v, %v; want %+v", c.Name, got, err, c.Claims)
		}
	}
	want := map[string]error{"malformed": errMalformed, "signature": errSignature, "expired": errExpired, "claims": errClaims}
	for _, c := range vs.Invalid {
		if _, err := v.verify(c.Token); !errors.Is(err, want[c.Error]) {
			t.Errorf("%s: err = %v, want %v", c.Name, err, want[c.Error])
		}
	}
}

func TestNewVerifierRejectsShortSecret(t *testing.T) {
	if _, err := newVerifier([]byte("short"), time.Now); err == nil {
		t.Fatal("accepted a short secret")
	}
}

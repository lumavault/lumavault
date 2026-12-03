package relay

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/lumavault/lumavault/services/downloader/internal/constants"
)

// Errors returned by verify, matching the error names in sdk/testdata/relay-ticket-vectors.json.
var (
	errMalformed = errors.New("relay token: malformed")
	errSignature = errors.New("relay token: bad signature")
	errExpired   = errors.New("relay token: expired")
	errClaims    = errors.New("relay token: invalid claims")
)

// Strict decoding rejects non-zero trailing bits, so every token has exactly one valid spelling.
var b64 = base64.RawURLEncoding.Strict()

// claims is a relay token's payload, signed by apps/api in src/auth/tickets.ts.
type claims struct {
	Kind string `json:"k"`
	// Exp is the expiry in Unix seconds.
	Exp  int64  `json:"exp"`
	Job  string `json:"job"`
	User string `json:"usr"`
}

// verifier checks relay tokens signed with the relay secret, in the Gateway ticket format.
type verifier struct {
	secret []byte
	now    func() time.Time
}

func newVerifier(secret []byte, now func() time.Time) (*verifier, error) {
	if len(secret) < constants.RelayMinSecretBytes {
		return nil, fmt.Errorf("relay secret must be at least %d bytes, got %d", constants.RelayMinSecretBytes, len(secret))
	}
	return &verifier{secret: append([]byte(nil), secret...), now: now}, nil
}

// verify checks the signature before decoding the payload, so unsigned input is never parsed.
func (v *verifier) verify(token string) (claims, error) {
	rest, ok := strings.CutPrefix(token, constants.RelayTokenPrefix)
	if !ok {
		return claims{}, errMalformed
	}
	body, sigText, ok := strings.Cut(rest, ".")
	if !ok || strings.Contains(sigText, ".") {
		return claims{}, errMalformed
	}
	sig, err := b64.DecodeString(sigText)
	if err != nil {
		return claims{}, errMalformed
	}
	if !hmac.Equal(sig, sign(v.secret, body)) {
		return claims{}, errSignature
	}
	raw, err := b64.DecodeString(body)
	if err != nil {
		return claims{}, errMalformed
	}
	var c claims
	if err := json.Unmarshal(raw, &c); err != nil {
		return claims{}, errMalformed
	}
	if c.Kind != constants.RelayTokenKind || c.Exp == 0 || c.Job == "" || c.User == "" {
		return claims{}, errClaims
	}
	if v.now().After(time.Unix(c.Exp, 0).Add(constants.RelayTokenClockSkew)) {
		return claims{}, errExpired
	}
	return c, nil
}

func sign(secret []byte, body string) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(constants.RelayTokenPrefix + body))
	return mac.Sum(nil)
}

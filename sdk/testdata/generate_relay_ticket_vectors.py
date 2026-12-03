#!/usr/bin/env python3
# Regenerates relay-ticket-vectors.json with an implementation independent of the Node minter
# and the downloader's relay. Run from the repo root: python3 sdk/testdata/generate_relay_ticket_vectors.py
#
# Relay tickets use the storage ticket format under their own secret:
# "v1." + base64url(payload JSON) + "." + base64url(HMAC-SHA256(secret, "v1." + payload)).
# Payload keys appear in this order, with no spaces: k, exp, job, usr. The relay accepts only kind "rl".
import base64
import hashlib
import hmac
import json
import os

SECRET = "lumavault-test-relay-secret-0123456789abcdef"
NOW = 1_800_000_000
SKEW = 30
KEY_ORDER = ["k", "exp", "job", "usr", "obj"]
JOB = "0b6f6c1e-5f1a-4c33-9d8e-2a7b4c5d6e7f"
USER = "user-123"


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def payload(claims):
    ordered = {k: claims[k] for k in KEY_ORDER if k in claims}
    return b64(json.dumps(ordered, separators=(",", ":")).encode("utf-8"))


def sign(body, secret=SECRET, prefix="v1."):
    signing_input = (prefix + body).encode("ascii")
    mac = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return prefix + body + "." + b64(mac)


def token(claims, **kwargs):
    return sign(payload(claims), **kwargs)


relay = {"k": "rl", "exp": NOW + 21600, "job": JOB, "usr": USER}

valid = [
    {"name": "relay", "token": token(relay), "claims": relay},
    {
        "name": "expired within clock skew",
        "token": token({"k": "rl", "exp": NOW - SKEW, "job": JOB, "usr": USER}),
        "claims": {"k": "rl", "exp": NOW - SKEW, "job": JOB, "usr": USER},
    },
]

good = token(relay)
body, mac = good[3:].split(".")
flipped_mac = mac[:-1] + ("A" if mac[-1] != "A" else "B")

invalid = [
    {"name": "missing signature", "token": "v1." + body, "error": "malformed"},
    {"name": "signature changed", "token": "v1." + body + "." + flipped_mac, "error": "signature"},
    {"name": "signed with another secret", "token": token(relay, secret="another-secret-0123456789abcdef0123"), "error": "signature"},
    {"name": "expired", "token": token({"k": "rl", "exp": NOW - SKEW - 1, "job": JOB, "usr": USER}), "error": "expired"},
    {"name": "storage read ticket", "token": token({"k": "rd", "exp": NOW + 60, "obj": "obj-123"}), "error": "claims"},
    {"name": "missing job", "token": token({"k": "rl", "exp": NOW + 60, "usr": USER}), "error": "claims"},
    {"name": "missing viewer", "token": token({"k": "rl", "exp": NOW + 60, "job": JOB}), "error": "claims"},
]

out = {
    "secret": SECRET,
    "now": NOW,
    "skewSeconds": SKEW,
    "valid": valid,
    "invalid": invalid,
}

path = os.path.join(os.path.dirname(__file__), "relay-ticket-vectors.json")
with open(path, "w") as f:
    json.dump(out, f, indent=2)
    f.write("\n")

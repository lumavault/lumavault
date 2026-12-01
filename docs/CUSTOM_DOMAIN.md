# Serving LumaVault on your own domain

These steps put a home LumaVault server on the internet under a domain you own, using Caddy as the
front door. Caddy gets free HTTPS certificates from Let's Encrypt on its own and forwards each
subdomain to the right service on this machine.

| Subdomain               | Serves                                         |
| :---------------------- | :--------------------------------------------- |
| `portal.<your domain>`  | The Portal web app                             |
| `cinema.<your domain>`  | The Cinema web app                             |
| `api.<your domain>`     | The API on port 4000                           |
| `storage.<your domain>` | The Storage Gateway on port 8080 (media bytes) |

The Storage Gateway must be public too: browsers stream video and download files from it
directly, using short-lived signed links that the API hands out.

## 1. DNS

At your DNS provider, add an A record for each of the four subdomains, pointing at your home's
public IP address (search "what is my IP"). If your provider supports it, a single wildcard
record `*.<your domain>` works as well.

If your home IP changes from time to time, use your DNS provider's dynamic DNS client or API to
keep the records current.

## 2. Router

Forward TCP ports 80 and 443 from your router to this machine's local IP address. Caddy needs
port 80 to prove to Let's Encrypt that you own the domain, and port 443 for HTTPS. Do not forward
4000, 8080, or 5432.

Some internet providers block ports 80 and 443 or put homes behind a shared IP (often called
CGNAT). If certificates never arrive, check with your provider.

## 3. Install Caddy

```bash
brew install caddy
```

If macOS asks whether Caddy may accept incoming connections, allow it.

## 4. Settings

Add these to `.env` at the repo root. Generate each secret with `openssl rand -hex 32`.

```
LUMAVAULT_DOMAIN=example.com
LUMAVAULT_TICKET_SECRET=...
LUMAVAULT_SERVICE_KEY=...
BETTER_AUTH_SECRET=...
```

Everything else is derived from the domain: the public URLs of each app, the sign-in cookie
shared across subdomains, and trusting Caddy's forwarded client address. Any of them can still be
overridden in `.env` (see `scripts/prod.sh`).

If you have not finished first-time setup yet, also set `LUMAVAULT_ADMIN_EMAIL` to your email,
or finish setup before going public. Until setup is done, whoever opens the Portal first becomes
the Super-Admin, and this setting limits that to your address.

Optional settings:

- `SMTP_URL` sends sign-in emails through a real mail server. Without it, they go to Mailpit,
  which you can read at http://localhost:8025 on this machine.
- `TMDB_API_KEY` turns on Cinema catalog lookups.

## 5. Run

Start Postgres and Mailpit, then build and serve everything:

```bash
docker compose up -d
```

```bash
make prod
```

The first start can take a minute while Caddy fetches certificates. Then open
`https://portal.<your domain>`. Ctrl-C stops everything. `make prod-build` builds without
starting anything.

Keep the Mac awake while serving, for example with `caffeinate -s make prod`.

## Troubleshooting

The API talks to the Gateway through its public address, `https://storage.<your domain>`, since
that is also the address it signs into browser links. Some routers cannot route a request from
inside the home network back to the home's own public IP (a feature called NAT loopback or
hairpinning). If uploads or media lookups fail with connection errors while browsing works, add
this line to `/etc/hosts` on the server so the request stays on the machine:

```
127.0.0.1 storage.example.com
```

Passkeys are tied to the Portal's hostname, so passkeys created on `localhost` do not carry over.
Sign in with an email link first and add a new passkey.

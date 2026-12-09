# Serving LumaVault on your own domain

These steps put a home LumaVault server on the internet under a domain you own. A free Cloudflare
Tunnel carries visitors to this machine, so you never open ports on your router, and it keeps
working behind a VPN or a changing home IP. Cloudflare handles HTTPS. On this machine, Caddy sends
each subdomain to the right service.

| Subdomain               | Serves                                         |
| :---------------------- | :--------------------------------------------- |
| `portal.<your domain>`  | The Portal web app                             |
| `cinema.<your domain>`  | The Cinema web app                             |
| `api.<your domain>`     | The API on port 4000                           |
| `storage.<your domain>` | The Storage Gateway on port 8080 (media bytes) |
| `relay.<your domain>`   | The downloader's Play now relay on port 8081   |

The Storage Gateway must be public too: browsers stream video and download files from it
directly, using short-lived signed links that the API hands out.

Cloudflare's free plan terms discourage serving lots of video through it. Light, personal use is
usually fine; heavy streaming may get flagged.

## 1. Move your domain's DNS to Cloudflare

1. Create a free account at https://dash.cloudflare.com and choose "Add a domain".
2. Pick the Free plan. Cloudflare shows two nameservers.
3. At the company you bought the domain from, replace its nameservers with those two.
4. Wait until Cloudflare emails that the domain is active. This is often minutes, sometimes hours.

## 2. Install the tools

```bash
brew install caddy cloudflared
```

## 3. Settings

Add these to `.env` at the repo root. Generate each secret with `openssl rand -hex 32`.

```
LUMAVAULT_DOMAIN=example.com
LUMAVAULT_TICKET_SECRET=...
LUMAVAULT_SERVICE_KEY=...
BETTER_AUTH_SECRET=...
LUMAVAULT_RELAY_SECRET=...
SMTP_URL=smtps://user:password@smtp.example.com:465
```

`SMTP_URL` is the mail server that sends invites, sign-in links and password resets, for example
your email provider's SMTP relay. The API refuses to start without it outside development.

Everything else is derived from the domain: the public URLs of each app, the sign-in cookie
shared across subdomains, and trusting the forwarded visitor address. Any of them can still be
overridden in `.env` (see `scripts/prod.sh`).

If you have not finished first-time setup yet, also set `LUMAVAULT_ADMIN_EMAIL` to your email,
or finish setup before going public. Until setup is done, whoever opens the Portal first becomes
the Super-Admin, and this setting limits that to your address.

Optional settings:

- `TMDB_API_KEY` turns on Cinema catalog lookups.

`make prod` also starts the Cinema downloader behind the VPN, so it needs the VPN settings from
[the downloader setup](../services/downloader/README.md#setup) too.

## 4. Create the tunnel, once

```bash
make prod-tunnel
```

A browser opens: sign in to Cloudflare and pick your domain. The command then creates a tunnel
named `lumavault` and the five subdomain records pointing at it. Running it again is harmless,
and adds any record a newer version needs.

## 5. Run

Start Postgres and Mailpit, then build and serve everything:

```bash
docker compose up -d
```

```bash
make prod
```

Open `https://portal.<your domain>`. Ctrl-C stops everything. `make prod-build` builds without
starting anything.

Keep the Mac awake while serving, for example with `caffeinate -s make prod`.

## Notes

The API signs browser links with the public storage address, but makes its own Gateway calls on
`http://127.0.0.1:8080` (`LUMAVAULT_GATEWAY_INTERNAL_URL`). Those calls never leave the machine,
so they keep working when a network filter or an outage blocks the domain from home.

Passkeys are tied to the Portal's hostname, so passkeys created on `localhost` do not carry over.
Sign in with an email link first and add a new passkey.

# Running prod on a Mac

LumaVault's real home is a NAS, set up with [the NAS guide](NAS.md). `make prod` runs that same
stack on a Mac, from images built out of your checkout, so you can try a change in the exact
prod setup before it ships. It is the same Docker Compose stack, with the same settings and the
same Cloudflare Tunnel setup.

## How it differs from the NAS

- The images are built from your checkout and tagged `local`, instead of pulled at a published
  commit. `make prod-build` builds them without starting anything.
- The settings live in `deploy/nas/.env` in your checkout. It is gitignored.
- The Mac needs a tunnel of its own. Two machines running one tunnel split visitors between
  them, so never reuse the NAS's token. Cloudflare lets each hostname point at one tunnel only,
  so the Mac also needs a different domain from the NAS.
- It starts with an empty database and empty data folders. Nothing is copied from `make dev`.
- The alert monitor stays off. Leave `monitor` out of `COMPOSE_PROFILES`, so only the NAS
  pushes alerts to your phone.

## Set it up

1. Install [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/) or
   [OrbStack](https://orbstack.dev).
2. Copy the settings template:

   ```bash
   cp deploy/nas/.env.example deploy/nas/.env
   ```

3. Follow the NAS guide's steps 2 (data folders), 4 (DNS), 5 (tunnel) and 6 (settings), using
   folders on the Mac and `deploy/nas/.env`. Set `LUMAVAULT_IMAGE_TAG=local`, so plain
   `docker compose` commands find the images `make prod` built.
4. Build and start everything:

   ```bash
   make prod
   ```

Open `https://portal.<your domain>` and finish first-time setup. The downloader stays off until
you turn it on in `deploy/nas/.env`, as in the NAS guide.

The stack keeps running in the background. Keep the Mac awake while it serves, for example with
`caffeinate -s` in a spare terminal.

## Everyday tasks

The NAS guide's everyday commands work from the repo root once you add the compose file:

```bash
docker compose -f deploy/nas/compose.yaml ps
```

```bash
docker compose -f deploy/nas/compose.yaml logs --tail 200 api
```

```bash
docker compose -f deploy/nas/compose.yaml stop
```

To run your latest code, run `make prod` again. It rebuilds the images and restarts the
containers whose image changed.

Passkeys are tied to the Portal's hostname, so passkeys created on `localhost` with `make dev`
do not carry over. Sign in with an email link first and add a new passkey.

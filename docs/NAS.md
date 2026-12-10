# Running LumaVault on a NAS

These steps take an empty Linux box, such as a home NAS, to a working LumaVault site on your own
domain. Everything runs in Docker from published images, so the NAS needs no source checkout and
no build tools. The stack starts itself after a reboot and restarts any container that crashes.

Visitors reach the NAS through a free Cloudflare Tunnel, so you never open ports on your router
and nothing listens on your home network. Cloudflare handles HTTPS.

| Subdomain               | Serves                                      |
| :---------------------- | :------------------------------------------ |
| `portal.<your domain>`  | The Portal web app                          |
| `cinema.<your domain>`  | The Cinema web app                          |
| `api.<your domain>`     | The API                                     |
| `storage.<your domain>` | The Storage Gateway (photo and video bytes) |
| `relay.<your domain>`   | The Cinema downloader's Play now relay      |

The relay answers with an error until you turn on the downloader.

## What runs

The stack lives in [`deploy/nas/compose.yaml`](../deploy/nas/compose.yaml). Docker calls the
project `lumavault`.

- `postgres` holds users, households, catalogs and every other record.
- `gateway` stores the media bytes.
- `api` serves the apps and runs background work. It creates and upgrades the database tables
  when it starts.
- `web` serves the Portal and Cinema and sends the api, storage and relay subdomains to their
  containers.
- `cloudflared` keeps the tunnel to Cloudflare open.
- `backup` saves Postgres and the media off the NAS each night, once you turn it on.
- `vpn` and `downloader` fetch Cinema downloads through a Surfshark VPN, once you turn them on.
  Nothing else depends on them, so the site keeps working when they stop.

## 1. Install Docker

Install Docker Engine with the Compose plugin by following
[Docker's guide for your distribution](https://docs.docker.com/engine/install/). On a NAS whose
system ships Docker (such as UGOS Pro), install its Docker app instead.

Make Docker start at boot, so the stack comes back after a power cut:

```bash
sudo systemctl enable --now docker
```

Check that it works:

```bash
docker compose version
```

## 2. Create the data folders

The stack keeps its data in three folders you choose.

- Postgres must be on a disk inside the NAS, never a network share. A database on a network
  share can be corrupted by a dropped connection.
- The Gateway folder holds every photo, movie and game, so put it on your big storage pool.
- The downloader folder holds partial downloads while they convert, up to 200 GiB. Create it
  even if you never turn the downloader on.

Each image runs as a fixed user, so give each folder to that user once. Postgres runs as user
70, and the Gateway and the downloader as user 10001. For example:

```bash
sudo mkdir -p /volume1/lumavault/postgres /volume1/lumavault/media /volume1/lumavault/downloader
```

```bash
sudo chown 70:70 /volume1/lumavault/postgres
```

```bash
sudo chown 10001:10001 /volume1/lumavault/media /volume1/lumavault/downloader
```

Swap in your own paths. Starting fresh is the plan: copying data over from an older LumaVault
is not covered here.

## 3. Get the stack files

Pick the version to run. Each image is tagged with the full git commit it was built from, and
all four images share one tag. Use a commit on `main` whose "Publish images" run finished, from
the repository's Actions tab.

Make a folder for the stack and download the compose file and the settings template from that
commit:

```bash
mkdir -p ~/lumavault && cd ~/lumavault
```

```bash
SHA=<full commit hash>
curl -fsSLo compose.yaml "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/compose.yaml"
curl -fsSLo .env "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/.env.example"
chmod 600 .env
```

The images are public, so pulling them needs no sign-in. If a pull answers "denied" or
"unauthorized", the packages are still private: a maintainer must switch each of `gateway`,
`api`, `web` and `downloader` to Public once, on the organization's Packages page under Package
settings, Change visibility.

## 4. Move your domain's DNS to Cloudflare

Skip this if your domain already uses Cloudflare.

1. Create a free account at https://dash.cloudflare.com and choose "Add a domain".
2. Pick the Free plan. Cloudflare shows two nameservers.
3. At the company you bought the domain from, replace its nameservers with those two.
4. Wait until Cloudflare emails that the domain is active. This is often minutes, sometimes hours.

Cloudflare's free plan terms discourage serving lots of video through it. Light, personal use is
usually fine; heavy streaming may get flagged.

## 5. Create the tunnel

The tunnel is set up in the Cloudflare dashboard, and the NAS only needs its token.

1. If an older LumaVault ran a tunnel for this domain (for example `make prod` on a Mac), remove
   its records first: in the domain's DNS page, delete the `portal`, `cinema`, `api`, `storage`
   and `relay` records that point at a `cfargotunnel.com` address. Then delete the old tunnel
   under Zero Trust, Networks, Tunnels. Cloudflare refuses a new hostname while an old record
   with the same name exists.
2. In the Cloudflare dashboard, open Zero Trust, then Networks, then Tunnels, and choose
   "Create a tunnel". Pick Cloudflared and name it, for example `lumavault`.
3. The next page shows install commands containing a long token after `--token`. Copy only the
   token. You do not need to run any of the commands.
4. Add five public hostnames to the tunnel, one per subdomain: `portal`, `cinema`, `api`,
   `storage` and `relay`, each on your domain. For every one, set the service type to HTTP and
   the URL to `web:8090`.

Anyone with the token can run your tunnel, so treat it like a password.

## 6. Fill in the settings

Open `.env` and fill in every line the comments do not mark as optional:

- `LUMAVAULT_IMAGE_TAG` is the commit hash from step 3.
- `LUMAVAULT_DOMAIN` is your domain, such as `example.com`.
- `LUMAVAULT_POSTGRES_DIR`, `LUMAVAULT_GATEWAY_DIR` and `LUMAVAULT_DOWNLOADER_DIR` are the
  folders from step 2.
- `LUMAVAULT_FREE_SPACE_RESERVE` is how much free disk the Gateway always leaves, such as
  `50GB`. It stops taking uploads once free space drops below it.
- `LUMAVAULT_TUNNEL_TOKEN` is the token from step 5.
- `POSTGRES_PASSWORD`, `LUMAVAULT_TICKET_SECRET`, `LUMAVAULT_SERVICE_KEY`, `BETTER_AUTH_SECRET`
  and `LUMAVAULT_RELAY_SECRET` each get their own random value. Make each one with
  `openssl rand -hex 32`.
- `SMTP_URL` is the mail server that sends invites, sign-in links and password resets, for
  example your email provider's SMTP relay.
- `LUMAVAULT_ADMIN_EMAIL` is your email. Until first-time setup is done, whoever opens the
  Portal first becomes the Super-Admin, and the site is public from its first start, so this
  limits that to you.

Leave the downloader settings at the end empty for now. The stack refuses to start while any
required setting is empty, and Postgres refuses the development password `lumavault`.

## 7. Start it

```bash
docker compose up -d
```

The first start pulls the images and creates the database, which takes a minute or two. Check
that every container is running and healthy:

```bash
docker compose ps
```

Then open `https://portal.<your domain>` and finish first-time setup.

## Turn on the downloader

The Cinema downloader fetches the movies and shows people request. All of its traffic goes
through a Surfshark VPN: it shares the `vpn` container's network, whose firewall lets it reach
only the tunnel and the other containers. If the tunnel drops, the downloader cannot reach the
internet at all. See [the downloader's README](../services/downloader/README.md) for how this is
enforced.

1. Get a WireGuard private key and address from Surfshark, as in
   [the downloader's setup](../services/downloader/README.md#setup), step 1.
2. Create a Super-Admin API key in the Portal at `/admin/api-keys`.
3. In `.env`, fill in `SURFSHARK_WIREGUARD_PRIVATE_KEY`, `SURFSHARK_WIREGUARD_ADDRESSES`,
   `LUMAVAULT_DOWNLOADER_HOME_IP` (your home public IP, from `curl https://api.ipify.org`) and
   `LUMAVAULT_DOWNLOADER_API_KEY`, and optionally `SURFSHARK_SERVER_COUNTRIES`.
4. Uncomment `COMPOSE_PROFILES=downloader` in `.env`, then start them:

```bash
docker compose up -d
```

Check that the VPN's public IP is a Surfshark address, not your home IP:

```bash
docker compose exec vpn wget -qO- http://127.0.0.1:8000/v1/publicip/ip
```

If the `vpn` container restarts, restart the downloader too, since it loses its network with it:
`docker compose restart downloader`.

## Turn on backups

Backups are off until you give the `backup` service a restic repository. Follow
[the backup guide](BACKUPS.md#turn-on-backups), putting the settings in this `.env`, and use
these commands in the stack folder in place of the `make` ones:

| Guide says         | On the NAS                                         |
| :----------------- | :------------------------------------------------- |
| `make backup-init` | `docker compose run --rm backup backup.sh init`    |
| `make backup`      | `docker compose run --rm backup backup.sh backup`  |
| `make restore`     | `docker compose run --rm backup backup.sh restore` |

After changing `.env`, run `docker compose up -d` so the service picks up the settings.

Restore only fills an empty database and an empty media folder:

1. Stop the app and the database with `docker compose stop api gateway postgres`.
2. Empty both folders from step 2, keeping the folders and their owners.
3. Start Postgres alone with `docker compose up -d --wait postgres`.
4. Run the restore. It takes the latest snapshot, or the one whose ID you add after `restore`.
5. Start everything with `docker compose up -d`.

## Everyday tasks

See what is running and whether it is healthy:

```bash
docker compose ps
```

Read a service's logs, for example the API's. Docker keeps the last 100 MB per container:

```bash
docker compose logs --tail 200 api
```

Upgrade: set `LUMAVAULT_IMAGE_TAG` in `.env` to the newer commit, download that commit's
`compose.yaml` and compare `.env.example` for new settings, then:

```bash
docker compose up -d
```

Stop everything. Stopped containers stay stopped across reboots until the next `up`:

```bash
docker compose stop
```

## What happens when something breaks

- A container whose main process exits is restarted by Docker on its own, without touching the
  others.
- After a reboot, Docker starts every container that was running. They may start in any order,
  so each one waits for what it needs: the API retries Postgres for a minute, then exits and is
  restarted to try again.
- A container that hangs without exiting shows as unhealthy in `docker compose ps`, but Docker
  does not restart it. Restart it by hand with `docker compose restart <service>`.

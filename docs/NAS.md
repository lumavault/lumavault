# Running LumaVault on a NAS

These steps take an empty Linux box, such as a home NAS, to a working LumaVault site on your own
domain. Everything runs in Docker from published images, so the NAS needs no source checkout and
no build tools. The stack starts itself after a reboot and restarts any container that crashes.

Visitors reach the NAS through a free Cloudflare Tunnel, so you never open ports on your router
and nothing listens on your home network. Cloudflare handles HTTPS. To stream at full speed at
home, you can add a home-network entrance for media (see Fast playback at home).

| Subdomain               | Serves                                      |
| :---------------------- | :------------------------------------------ |
| `portal.<your domain>`  | The Portal web app                          |
| `cinema.<your domain>`  | The Cinema web app                          |
| `api.<your domain>`     | The API                                     |
| `storage.<your domain>` | The Storage Gateway (photo and video bytes) |
| `relay.<your domain>`   | The Cinema downloader's Play now relay      |
| `status.<your domain>`  | The monitor's status page, for you alone    |

The relay answers with an error until you turn on the downloader.

## What runs

The stack lives in [`deploy/nas/compose.yaml`](../deploy/nas/compose.yaml). Docker calls the
project `lumavault`.

- `postgres` holds users, households, catalogs and every other record.
- `migrate` runs once each time you start the stack. When an upgrade changes the database, it
  saves a copy of Postgres first, then creates and upgrades the tables. The API starts only once
  it succeeds.
- `gateway` stores the media bytes.
- `api` serves the apps and runs background work.
- `web` serves the Portal and Cinema and sends the api, storage and relay subdomains to their
  containers.
- `cloudflared` keeps the tunnel to Cloudflare open.
- `backup` saves Postgres and the media off the NAS each night, once you turn it on.
- `gatus` watches the other containers and sends a push to your phone when something needs
  attention, and another when it is fixed.
- `vpn` and `downloader` fetch Cinema downloads through a Surfshark VPN, once you turn them on.
  Nothing else depends on them, so the site keeps working when they stop.
- `lan-storage` and `lan-dns` let home devices stream media without going through the tunnel,
  once you turn them on.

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

The stack keeps its data in four folders you choose.

- Postgres must be on a disk inside the NAS, never a network share. A database on a network
  share can be corrupted by a dropped connection.
- The Gateway folder holds every photo, movie and game, so put it on your big storage pool.
- The downloader folder holds partial downloads while they convert. Put it on a disk of its
  own, apart from the Gateway folder, so a big download cannot fill the disk your media lives
  on. A 500 GB SSD works, and so does a 2 TB one: a job holds room for twice its source file,
  and more space just lets more jobs run at once. Create the folder even if you never turn the
  downloader on.
- The dumps folder holds a copy of Postgres from before each upgrade that changed it, the
  newest 5. Each copy is about the size of the database. Keep it outside the Postgres folder.

Each image runs as a fixed user, so give each folder to that user once. Postgres runs as user
70, and the Gateway, the downloader and the migrations as user 10001. For example:

```bash
sudo mkdir -p /volume1/lumavault/postgres /volume1/lumavault/media /volume1/lumavault/downloader /volume1/lumavault/dumps
```

```bash
sudo chown 70:70 /volume1/lumavault/postgres
```

```bash
sudo chown 10001:10001 /volume1/lumavault/media /volume1/lumavault/downloader /volume1/lumavault/dumps
```

The dumps hold every account and record, so keep that folder private:

```bash
sudo chmod 700 /volume1/lumavault/dumps
```

Swap in your own paths. Starting fresh is the plan: copying data over from an older LumaVault
is not covered here.

## 3. Get the stack files

Pick the version to run. Each image is tagged with the full git commit it was built from, and
all four images share one tag. Use a commit on `main` whose "Publish images" and "CI" runs both
passed, from the repository's Actions tab.

Make a folder for the stack and download the compose file and the settings template from that
commit:

```bash
mkdir -p ~/lumavault && cd ~/lumavault
```

```bash
SHA=<full commit hash>
curl -fsSLo compose.yaml "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/compose.yaml"
curl -fsSLo .env "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/.env.example"
curl -fsSLo upgrade.sh "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/upgrade.sh"
curl -fsSLo restart.sh "https://raw.githubusercontent.com/lumavault/lumavault/$SHA/deploy/nas/restart.sh"
chmod 600 .env
chmod +x upgrade.sh restart.sh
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
- `LUMAVAULT_POSTGRES_DIR`, `LUMAVAULT_GATEWAY_DIR`, `LUMAVAULT_DOWNLOADER_DIR` and
  `LUMAVAULT_DUMPS_DIR` are the folders from step 2.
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
- `LUMAVAULT_NTFY_TOPIC`, `LUMAVAULT_NTFY_TOKEN`, `LUMAVAULT_STATUS_TOKEN` and
  `LUMAVAULT_BACKUP_PING_TOKEN` are the alert settings. Follow steps 1 and 2 of
  [Turn on alerts](#turn-on-alerts) to fill them in.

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
   `LUMAVAULT_DOWNLOADER_API_KEY`, and optionally `SURFSHARK_SERVER_COUNTRIES` and `SURFSHARK_SERVER_CITIES`.
4. Uncomment `COMPOSE_PROFILES=downloader` in `.env`, then start them:

```bash
docker compose up -d
```

Check that the VPN's public IP is a Surfshark address, not your home IP:

```bash
docker compose exec vpn wget -qO- http://127.0.0.1:8000/v1/publicip/ip
```

If the `vpn` container restarts, the downloader loses its network with it. About 30 seconds later
it exits, and Docker starts it again on the VPN's new network. Docker cannot start it while the
VPN is stopped, so after you stop the VPN yourself, bring both back with `docker compose up -d`.
`docker compose ps` shows the downloader as unhealthy while the tunnel is down.

### Use the Intel GPU

When the downloader starts, it checks what it can do on the NAS's Intel GPU: encode H.264 and
10-bit HEVC, and turn HDR into standard range. Its user must belong to the group that owns the
GPU, whose number differs between machines. Read it on the NAS:

```bash
stat -c %g /dev/dri/renderD128
```

Set `LUMAVAULT_GPU_GROUP` in `.env` to that number, run `docker compose up -d`, then check what
works:

```bash
docker compose logs downloader | grep gpu
```

The `gpu checked` line lists each GPU feature as `true` or `false`, and a line before it says why
one failed. The downloader runs without a working GPU too.

### Scratch space

The downloader checks the real free space on its disk before each job, and keeps
`LUMAVAULT_DOWNLOADER_DISK_FLOOR` free. The default is `50GiB`. A job that does not fit waits
until space frees up. A file bigger than the whole disk minus the floor is skipped.

Write the floor in B, MiB, GiB or TiB. It does not read `GB`. To change it, uncomment the line
in `.env` and run `docker compose up -d`.

If the downloader folder is on the same disk as the Gateway folder, raise the floor to at least
`LUMAVAULT_FREE_SPACE_RESERVE`. Otherwise a download can use the space the Gateway holds back
and stop uploads. Moving to a bigger disk later needs no change: the floor does not depend on
the disk's size.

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

## Turn on alerts

The `gatus` container checks the stack every minute or so and sends a push to your phone through
[ntfy.sh](https://ntfy.sh) when something needs attention. Each problem sends one push when it
starts and one "resolved" push when it clears, and never repeats in between.

| Check              | Pushes when                                                                            |
| :----------------- | :------------------------------------------------------------------------------------- |
| `stack/api`        | The API is not ready, about 3 minutes after it stops                                   |
| `stack/gateway`    | The Storage Gateway cannot write to its data folder, after about 3 minutes             |
| `stack/web`        | The web container stops answering, after about 3 minutes                               |
| `stack/disk`       | Free media space drops below the reserve plus 10% of the disk, checked every 5 minutes |
| `stack/downloader` | The downloader has not checked in for 15 minutes, once you turn this check on          |
| `backup/nightly`   | A backup fails, or no backup has worked for 26 hours                                   |

A problem pushes after 3 failed checks in a row and resolves after 2 good ones. A backup pushes
on its first failure and resolves on the next good backup. Until you
[turn on backups](#turn-on-backups), expect the backup push a day after the first start: it is
telling you that nothing is backed up.

A NAS that loses power or internet cannot push anything. For that, the monitor also pings
[healthchecks.io](https://healthchecks.io) every 5 minutes, which alerts you when the pings stop
(step 4).

### 1. Set up ntfy

1. Create a free account at https://ntfy.sh/app (Sign up, in the menu).
2. Pick a topic name. On ntfy.sh anyone who knows a topic's name can read it unless you reserve
   it, which needs a paid plan, so make the name hard to guess, for example
   `lumavault-` followed by the output of `openssl rand -hex 8`.
3. In the web app's Account page, under Access tokens, create a token. It starts with `tk_`.
4. Install the ntfy app on your phone from its app store and subscribe to your topic on
   ntfy.sh.

To check the phone receives pushes, send one from the NAS:

```bash
curl -H "Authorization: Bearer <your token>" -d "Hello from the NAS" https://ntfy.sh/<your topic>
```

### 2. Fill in the alert settings

In `.env`:

- `LUMAVAULT_NTFY_TOPIC` and `LUMAVAULT_NTFY_TOKEN` are the topic and token from step 1.
- `LUMAVAULT_STATUS_TOKEN` and `LUMAVAULT_BACKUP_PING_TOKEN` each get their own random value from
  `openssl rand -hex 32`. The first lets the monitor read the API's disk and downloader checks,
  the second lets the backup report each run.

Then run `docker compose up -d`.

### 3. Open the status page

The status page at `status.<your domain>` lists every check and its recent results. It has no
login of its own, so put Cloudflare Access in front of it before you give it a hostname:

1. In the Cloudflare dashboard, open Zero Trust, then Access, then Applications, and choose
   "Add an application". Pick Self-hosted.
2. Name it, for example `LumaVault status`, and set the domain to `status.<your domain>`.
3. Add a policy with the action Allow that includes your email under Emails. Save it.
4. In Zero Trust, Networks, Tunnels, open your tunnel and add a sixth public hostname:
   `status` on your domain, service type HTTP, URL `gatus:8080`.

Opening `status.<your domain>` now asks for your email and sends you a one-time code.

### 4. Add the outside dead-man switch

This is optional, and it is the only way to hear about a power cut or a lost internet line.

1. Create a free account at https://healthchecks.io and add a check.
2. Set its period to 5 minutes and its grace time to 10 minutes.
3. Under Integrations, pick how it reaches you. Its ntfy integration can push to the same topic.
4. Copy the check's ping URL, such as `https://hc-ping.com/<uuid>`, into
   `LUMAVAULT_HEALTHCHECKS_URL` in `.env`, and run `docker compose up -d`.

Within 5 minutes the check in healthchecks.io turns green. Leave the setting empty to turn it off.

### 5. Watch the downloader

Once the [downloader](#turn-on-the-downloader) runs, uncomment
`LUMAVAULT_WATCH_DOWNLOADER=true` in `.env` and run `docker compose up -d`. The check stays off
until then, since a downloader that is off never checks in. A stopped VPN cuts the downloader
off, so this check covers the VPN too.

### Test your alerts

Try each of these once. Each one should send a push, and undoing it a "resolved" push.

1. Stop the API with `docker compose stop api`. A push arrives within about 3 minutes. Start it
   again with `docker compose start api`.
2. With backups on, fail one by running it with the wrong restic password:
   `docker compose run --rm -e RESTIC_PASSWORD=wrong backup backup.sh backup`. A push arrives at
   once. Run a good one with `docker compose run --rm backup backup.sh backup` to resolve it.
3. Make the disk look full: set `LUMAVAULT_FREE_SPACE_RESERVE=1000000TB` in `.env` and run
   `docker compose up -d`. A push arrives within about 15 minutes. Put the old value back and
   run `docker compose up -d`; the "resolved" push takes about 10 minutes.
4. Stop the VPN with `docker compose stop vpn`. A push arrives after about 18 minutes. Start it
   with `docker compose start vpn`, then `docker compose restart downloader`.
5. Unplug the NAS's network cable. healthchecks.io alerts within about 15 minutes. Plug it back
   in, and the monitor's next ping clears it.

## Fast playback at home

Without this, a device at home streams from the NAS out through the internet and back down
the tunnel. That caps every stream at your internet upload speed, so 4K movies buffer.

Turning it on adds two small services, each with its own address on your home network:

- `lan-storage` serves `storage.<your domain>` straight from the NAS, with a real HTTPS
  certificate.
- `lan-dns` is a DNS server that answers `storage.<your domain>` with that address, and passes
  every other name on to the internet as usual.

A device uses the fast path once its DNS is set to `lan-dns`. Everything else keeps using the
tunnel, and the device still works away from home. Point routers that allow local DNS records
at `lan-storage` instead. Xfinity's gateway cannot, so set DNS on each device by hand.

1. In Cloudflare, go to My Profile, API Tokens, Create Token, and use the "Edit zone DNS"
   template with your domain as the zone. The NAS uses it to prove it owns the domain to Let's
   Encrypt. Treat it like a password.
2. Pick two free addresses on your home network for the two services. They must sit outside the
   range your router hands out. On Xfinity, open `http://10.0.0.1`, go to Gateway, Connection,
   Local IP Network, and lower the DHCP ending address, such as to `10.0.0.249`. Then use
   `10.0.0.250` and `10.0.0.251`.
3. Fill in the Fast playback settings in `.env`. `ip -4 route show default` on the NAS shows
   the interface after `dev` and the router's address after `via`. Add `lan` to
   `COMPOSE_PROFILES`, such as `COMPOSE_PROFILES=downloader,lan`.
4. Run `docker compose up -d`. `docker compose logs lan-storage` says
   `certificate obtained successfully` within a minute or two.
5. On the Apple TV, go to Settings, Network, pick the connection, then Configure DNS, Manual, and
   enter the `lan-dns` address.

Check it from a computer at home. The NAS cannot reach these two addresses itself, so run these
elsewhere:

```bash
dig +short @10.0.0.251 storage.example.com
curl -sS -o /dev/null -w '%{http_code}\n' --resolve storage.example.com:443:10.0.0.250 https://storage.example.com/readyz
```

The first prints the `lan-storage` address, and the second prints `200`.

The Apple TV can only have one DNS server. When the NAS is off, it loses the internet too: set
Configure DNS back to Automatic until the NAS is back.

## Turn on Chromecast

Viewers can send a library title from the Cinema web player in Chrome to a TV with Chromecast.
The TV plays it in a receiver, a web page it opens from
`https://cinema.<your domain>/receiver.html`. A TV only opens a receiver that is registered with
Google, so Chromecast is off, and the player shows no Cast button, until you register yours and
put its application ID in `.env`.

Casting works from Chrome on a computer or an Android phone, on the same Wi-Fi network as the
TV. Chrome on an iPhone cannot cast. A cast stream always travels through the tunnel, also at
home, so it is limited by your internet upload speed.

### 1. Register the receiver

1. Open the [Google Cast SDK Developer Console](https://cast.google.com/publish) and sign in
   with a Google account. Google charges 5 USD once to register the account and does not refund
   it. The account's email cannot be changed later.
2. Click "Add New Application" and choose "Custom Receiver".
3. Enter a name, such as `LumaVault Cinema`, and the URL
   `https://cinema.<your domain>/receiver.html`. Leave "Supports relay casting" and "Supports
   casting to audio-only devices" unchecked.
4. Click "Save". The next page shows the application ID. Note it down, then click "Done".

### 2. Add your TV

Until you publish the receiver, it opens only on the devices you add in the console.

1. Find the TV's Cast serial number. A TV with Chromecast built in, such as an Android TV, has
   several serial numbers, and the console needs this one. Open the console in Chrome on a
   computer on the TV's Wi-Fi network, click Chrome's Cast button, choose "Cast tab" and pick
   the TV. The TV shows the number and reads it aloud, so you can tell a zero from the letter O.
2. In the console, click "Add New Device". Enter the serial number and a description, which is
   only a name for you, and click "OK".
3. Wait fifteen minutes. The device's status then reads "Ready for Testing".
4. Restart the TV: unplug its power cable, then plug it back in.

If casting the console does not work, turn on developer mode on the TV instead: go to Settings,
System, About, and press "Android TV OS build" several times. The number is then under Settings,
Device Preferences, Google Cast, or under Settings, System, Cast, depending on the model.

A factory reset gives the TV a new Cast serial number. Add the new number in the console and go
through the wait and the restart again.

### 3. Set the application ID

Set `LUMAVAULT_CAST_APP_ID` in `.env` to the application ID, then run:

```bash
docker compose up -d
```

The web container restarts with the new setting and hands the ID to the Cinema web app. To
check, open `https://cinema.<your domain>/config.js`: it lists the ID as `castAppId`. Then open
a title in Chrome, and the player shows a Cast button.

To turn Chromecast off again, empty the setting and run the same command.

### 4. Let other people cast

An unpublished receiver does not open on a TV you have not added. So each beta tester needs one
of two things:

- Their own TV added in your console, as in step 2. They cannot sign in to your console, so they
  read the Cast serial number from their TV's settings in developer mode and send it to you.
  After you add it, they wait the fifteen minutes and restart the TV.
- A published receiver. Publishing makes it open on every Cast device, so nobody's TV has to be
  added.

To publish, open the application in the console with "Edit" and fill in everything Google asks
for there, such as the title, the description, the category and the icon. Google publishes
nothing while any of it is missing. You can choose not to list the receiver on Google's app
page. Then click "Publish", check the preview, and click "Publish" again. A published receiver
must be served over HTTPS, which the Cinema web address already is.

Publishing does not open your library. The receiver plays only the links a signed-in viewer
sends it from the player.

Any later change in the console, such as a new receiver URL after you move to another domain,
takes effect only once you publish again.

## Reach the NAS from anywhere

The tunnel only carries the web apps. To sign in over SSH when you are away from home, for
example to run `./upgrade.sh` or fix a broken container, put the NAS on
[Tailscale](https://tailscale.com), a free private network between your own devices. It opens no
ports on your router and runs outside the stack, so it still works when the stack is down.

1. Turn on SSH on the NAS. On UGOS Pro it is under Terminal in the Control Panel.
2. Install Tailscale on the NAS from its app store and sign in. If the app store has no
   Tailscale, run the `tailscale/tailscale` image with host networking instead.
3. In the [Tailscale admin console](https://login.tailscale.com/admin/machines), open the NAS's
   menu and choose "Disable key expiry". Otherwise its key runs out after a few months and the
   NAS drops off your network until someone at home signs it in again.
4. Install Tailscale on your laptop and phone, and sign in to the same account.

Then sign in from anywhere with the NAS's name from the admin console:

```bash
ssh <nas user>@<nas name>
```

The NAS's own web UI answers on the same name, on UGOS Pro at `http://<nas name>:9999`.

Use an SSH key rather than a password, and never forward port 22 on your router. Keep an SSH app
with your key on your phone for emergencies.

As a second way in, turn on your NAS maker's own remote access, such as UGREENlink on UGOS Pro.
It has no SSH, but its web UI can restart containers in the Docker app.

### Before you travel

- Check SSH from outside your home network, for example on your phone's hotspot.
- Set the NAS to power on again after a power cut, in its power settings.
- Run [Test your alerts](#test-your-alerts), so problems reach your phone.

## Everyday tasks

See what is running and whether it is healthy:

```bash
docker compose ps
```

Read a service's logs, for example the API's. Docker keeps the last 100 MB per container:

```bash
docker compose logs --tail 200 api
```

Restart everything, for example after changing `.env`. The script checks `.env` first, stops
the downloader so it hands its running jobs back, takes every container down, brings them back
up, and waits until all are healthy:

```bash
./restart.sh
```

Stop everything. Stopped containers stay stopped across reboots until the next `up`:

```bash
docker compose stop
```

## Free the space of duplicate MP4s

Titles stored before downloads became HLS-only are stored twice: as a whole MP4 and as the HLS
pieces the players use. This command deletes the MP4s that are not needed any more. Nothing
else runs it: an upgrade or a restart never deletes an MP4.

First, list what would go. This changes nothing:

```bash
cd ~/lumavault && sudo docker compose exec api node --conditions=@lumavault/dist dist/tools/delete-duplicate-mp4s.js
```

It shows each MP4 it would keep and why, each MP4 it would delete, and the space that frees. It
keeps the MP4 of any title that has no HLS video, has an audio track that is not stored on its
own, has no audio track at all, or has stored files that are already released.

Next, play a few of the titles it would delete, in the Cinema app on an iPhone, iPad or Apple TV.
That app plays the HLS version. The web app is no test here: when HLS fails, it switches to the
MP4 without saying so. The command does not check that the HLS files play.

> **Warning:** The next command deletes the listed MP4s for good. Anyone watching one of them at
> that moment is cut off, so run it when nobody is watching. They can press play again to watch
> the HLS version.

```bash
cd ~/lumavault && sudo docker compose exec api node --conditions=@lumavault/dist dist/tools/delete-duplicate-mp4s.js --delete
```

- It checks each title again right before deleting its MP4. The HLS video, audio and subtitles
  stay.
- You can stop it with Ctrl-C and run it again. If a delete fails, the API tries it again every
  10 minutes.
- The library's used space drops at once. The disk gets the space back when the Storage Gateway
  next clears unused chunks, which it does every hour.
- The Gateway refuses to clear more than half of all its chunks at once. If the disk's free space
  has not grown after an hour or two, open **Workers** in the Portal's admin area and choose
  **Approve sweep** on the **Storage chunk GC** card.

## Try local UI changes against the NAS

Run the Portal or Cinema web app from your Mac against the NAS's real data. Vite on your Mac
forwards `/api` to the NAS API and makes the calls look like they came from the real web app,
so no NAS setting has to change. Run these from the repo on your Mac, not on the NAS. In a
fresh checkout, run `make sdk/web/dist/index.js` once first to build the generated code.

```bash
pnpm --filter @lumavault/portal dev:nas
```

```bash
pnpm --filter @lumavault/cinema dev:nas
```

Then open http://localhost:3000 (Portal) or http://localhost:3002 (Cinema) and sign in on the
Portal. Cinema shares the sign-in.

- The NAS domain comes from `LUMAVAULT_DOMAIN` in the shell, or else from the main checkout's
  `.env`. Never commit it.
- This is live data. Everything you click really happens on the NAS. A red LIVE NAS badge at
  the top of every page reminds you.
- Sign in with your password. Passkeys and email links are tied to the real domain, so they
  do not work here.
- Use Chrome. The NAS's session cookie is marked secure, which Chrome accepts on `localhost`
  but Safari may not.
- The Mac must reach `api.<domain>`, and `storage.<domain>` for uploads and playback.

## Read the database without the owner password

When you look into a problem, it helps to read the Cinema tables directly: jobs, requests,
files and tracks. This optional setup adds a database login that can only read them. It cannot
change anything, and it cannot read accounts, sessions or households. It needs no `sudo` to
use, so you can hand it to a script or a tool that only has SSH.

Run every command in the stack folder on the NAS.

1. Make a password file. Only your NAS user can read it, and the password never shows on
   screen:

   ```bash
   (umask 077 && printf '127.0.0.1:5433:lumavault:probe:%s\n' "$(openssl rand -hex 24)" > .pgpass-probe)
   ```

2. Create the login, a Postgres role called `probe`. If any line fails, nothing is created:

   ```bash
   sudo docker compose exec -T postgres psql -U lumavault -d lumavault -v ON_ERROR_STOP=1 --single-transaction <<'SQL'
   CREATE ROLE probe LOGIN;
   ALTER ROLE probe SET statement_timeout = '15s';
   ALTER ROLE probe SET default_transaction_read_only = on;
   GRANT USAGE ON SCHEMA cinema TO probe;
   GRANT SELECT ON ALL TABLES IN SCHEMA cinema TO probe;
   ALTER DEFAULT PRIVILEGES FOR ROLE lumavault IN SCHEMA cinema GRANT SELECT ON TABLES TO probe;
   REVOKE SELECT ON cinema.sources FROM probe;
   GRANT SELECT (id, name, enabled, last_checked_at, last_error, created_at, updated_at) ON cinema.sources TO probe;
   SQL
   ```

   - It reads every Cinema table, including ones a later upgrade adds.
   - It cannot read the link of a source add-on, because that link can hold an account key.
     A column added to the sources table later stays hidden until you grant it.
   - A query stops after 15 seconds, so a slow one cannot hold the database up.

3. Give the role the password from the file:

   ```bash
   printf "ALTER ROLE probe PASSWORD '%s';\n" "$(cut -d: -f5 .pgpass-probe)" | sudo docker compose exec -T postgres psql -U lumavault -d lumavault -v ON_ERROR_STOP=1
   ```

4. Let the NAS itself reach Postgres. Create `compose.override.yaml` beside `compose.yaml` with
   the lines below. Docker Compose reads that file by itself, and an upgrade never replaces it.
   The address `127.0.0.1` means only programs on the NAS can connect, not your home network.
   The port is 5433 because a UGREEN NAS already runs its own Postgres on 5432.

   ```yaml
   services:
     postgres:
       ports:
         - 127.0.0.1:5433:5432
   ```

   > **Warning:** The next command restarts Postgres. The apps show errors for a few seconds
   > and then recover by themselves. Run it when no download is about to finish.

   ```bash
   sudo docker compose up -d --no-deps postgres
   ```

5. Run a query, on the NAS or over SSH. It needs `psql` on the NAS, which UGREEN's system
   includes:

   ```bash
   PGPASSFILE=.pgpass-probe psql -h 127.0.0.1 -p 5433 -U probe -d lumavault -c 'select count(*) from cinema.download_jobs'
   ```

To check the limits, run `select count(*) from auth.user` the same way. It must answer
`permission denied for schema auth`.

To remove it all, delete `compose.override.yaml` and `.pgpass-probe`, run the command from
step 4 again, and drop the role:

```bash
sudo docker compose exec -T postgres psql -U lumavault -d lumavault -c 'DROP OWNED BY probe' -c 'DROP ROLE probe'
```

## Upgrade

Sign in to the NAS over SSH and run the upgrade script in the stack folder:

```bash
cd ~/lumavault && ./upgrade.sh
```

It upgrades to the newest commit on `main` whose images are published and whose CI run on
`main` passed. To pick the version yourself, add its commit hash, full or short:

```bash
./upgrade.sh 28335bd
```

A commit gets its images about two minutes after it lands, while CI is still testing it. Naming
a commit takes it as soon as its images exist, without waiting for CI, and warns when CI has not
passed for it. To take the newest commit on `main` that way, name `main`:

```bash
./upgrade.sh main
```

It says what it is doing as it goes. It starts with the version the stack is on and whether your
copy of the script matches that version's.

A copy from before the script updated itself stays old. If `grep -c 'mv -f' upgrade.sh` prints 0,
yours is one of those, so replace both scripts once, by hand:

```bash
curl -fsSLo upgrade.sh https://raw.githubusercontent.com/lumavault/lumavault/main/deploy/nas/upgrade.sh
```

```bash
curl -fsSLo restart.sh https://raw.githubusercontent.com/lumavault/lumavault/main/deploy/nas/restart.sh
```

The script does the risky checks while the old version is still serving:

- It downloads that commit's `compose.yaml` and lists any settings its `.env.example` has that
  your `.env` does not.
- It pulls the new images and checks that the new `compose.yaml` accepts your `.env`. If either
  fails, it puts the old files back and the stack keeps running, untouched.
- It replaces `upgrade.sh` and `restart.sh` with that commit's copies, so the next run uses them.
  A change you made to either by hand is overwritten.
- Only then does it stop the downloader, so it hands its running jobs back while the API still
  answers. Then it stops the API, so nothing writes to the database while it is copied and
  upgraded, and starts the stack again. It waits until every container is healthy.
- Downloads that were running start again from the beginning once the stack is back.

When the stack is already on that commit, it leaves the stack alone and only replaces the two
scripts.

It ends by listing the newer commits on `main` it skipped, and why: no images yet, or tests
still running or failed. Run the script again later to pick those up. The script reads CI
results from GitHub with `jq`, which UGOS Pro includes.

To upgrade by hand instead, set `LUMAVAULT_IMAGE_TAG` in `.env` to the newer commit, download
that commit's `compose.yaml` as in step 3, run `docker compose stop downloader`, then
`docker compose stop api`, then `docker compose up -d`.

When the new version changes the database, `migrate` first saves a copy of Postgres in the
dumps folder, named by the time it was taken, such as `lumavault-2026-12-10T06-43-43Z.dump`.
`docker compose logs migrate` shows which file it wrote, or that nothing needed changing.

If a migration fails, `docker compose up -d` stops with `service "migrate" didn't complete
successfully`, and the API stays down. `docker compose logs migrate` says what failed and which
dump holds the database as it was before. There is no going back to an older version: wait for
a release that fixes the migration, then restore that dump as below before you upgrade to it.

### Restore the pre-migration dump

A failed migration can leave some tables changed. This puts the whole database back the way the
dump saved it. Anything written after the dump is lost, which is nothing when you stopped the
API first.

1. Set `LUMAVAULT_IMAGE_TAG` in `.env` to the release that fixes the migration.
2. Stop the API, if it is running:

   ```bash
   docker compose stop api
   ```

3. Empty the database:

   ```bash
   docker compose exec postgres dropdb -U lumavault --force lumavault
   ```

   ```bash
   docker compose exec postgres createdb -U lumavault lumavault
   ```

4. Load the dump, swapping in its file name from the dumps folder:

   ```bash
   docker compose run --rm --no-deps migrate sh -c 'pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname="$DATABASE_URL" /dumps/lumavault-2026-12-10T06-43-43Z.dump'
   ```

5. Start the stack again. The fixed release's migrations run on the restored database:

   ```bash
   docker compose up -d
   ```

## What happens when something breaks

- A container whose main process exits is restarted by Docker on its own, without touching the
  others.
- After a reboot, Docker starts every container that was running. They may start in any order,
  so each one waits for what it needs: the API retries Postgres for a minute, then exits and is
  restarted to try again.
- A container that hangs without exiting shows as unhealthy in `docker compose ps`, but Docker
  does not restart it. Restart it by hand with `docker compose restart <service>`.

# Cinema downloader

The downloader claims Cinema download jobs from the API, fetches each file over HTTPS or BitTorrent, converts it with ffmpeg, and stores it on the Storage Gateway. Text subtitles inside the file, and loose subtitle files that come with it in a torrent, are converted to WebVTT and attached to the new media file. When none of those is a full English track (forced tracks do not count), English DVD and Blu-ray (PGS) picture subtitles are read as text with OCR (mkvextract and subtile-ocr, each track capped at 15 minutes); other picture subtitles are skipped. A subtitle that fails never fails the job. The file's audio tracks are recorded with it. Every file is stored as HLS pieces: a video-only file and one audio file per track, taken from the source, so the player streams it over HLS and can switch languages. No whole MP4 is stored.

All of its traffic goes through the Surfshark VPN. It runs inside the network of a [gluetun](https://github.com/qdm12/gluetun) container, so the WireGuard tunnel is its only way out. Only the API and Gateway bypass the tunnel. If the tunnel drops, gluetun's firewall (the kill switch) blocks everything else, and the downloader stops claiming jobs until the tunnel is back.

`make dev` starts the VPN and the downloader with everything else, and Ctrl-C stops them. There is no way to run the downloader without the VPN: it refuses to start until the VPN settings below are in `.env`. On a NAS, and with `make prod`, the stack runs them instead; see [Turn on the downloader](../../docs/NAS.md#turn-on-the-downloader).

## Stored quality and upgrades

After conversion the downloader probes the file and reports its height, video codec, duration, and the preset it matches when it finishes the job. The preset comes from width or height, whichever reaches it, since widescreen films are shorter than their tier: 4K from 3200 wide or 1800 high, 1080p from 1600 or 900, 720p from 1100 or 650, and Play now below that. A 4K copy of at least 15 GiB per hour is 4K Remux.

An upgrade job carries the stored copy's preset and duration. The downloader fails the candidate before uploading when the new copy is not a higher preset, or when its duration differs by more than the smaller of 2% and 2 minutes, so the next candidate is tried. A stored duration of 0 skips the duration check.

## Stereo fallbacks for stored tracks

Some players cannot play surround sound, so each stored surround track gets a stereo AAC copy beside it. When the downloader has no job and no quality copy to make, it asks the API for tracks that have none, newest file first. It reads one track from the Gateway, mixes it down to stereo, and uploads the result. An hour of 5.1 audio takes about a minute on an Apple Silicon Mac.

A claimed job stops this work at once, and the track in hand starts over later. A track that cannot be decoded is given up after 3 tries, and one that cannot be read after 10, which takes about an hour. An outage, a full library or a full scratch disk never counts as a try. Giving up is permanent.

## How the VPN is enforced

- The downloader shares gluetun's network, so it has no route of its own.
- gluetun allows one destination outside the tunnel: under `make dev`, the host IP running the API and Gateway; on a NAS, the stack's own Docker network. The NAS stack gives the API and Gateway fixed addresses there, because names would resolve through gluetun's DNS, which is down with the tunnel.
- On startup the downloader asks gluetun's control server whether the tunnel is running and for its public IP. It exits if the tunnel is not up, if there is no public IP yet, or if the public IP is your home IP. It waits up to 2 minutes for the tunnel first.
- Before every job claim it checks again, and claims nothing while the check fails.
- Surfshark has no port forwarding, so no peer can connect in. The downloader also never uploads to peers.

## Setup

1. Get a WireGuard key from Surfshark:
   1. Log in to Surfshark and open VPN, then Manual setup, then Desktop or mobile, then WireGuard.
   2. Choose "I don't have a key pair", name it, and generate a new key pair.
   3. Copy the private key.
   4. Pick any location and download its config file. Copy the IPv4 address from its `Address` line, such as `10.14.0.2/16`. It is the same for every Surfshark server.
2. Copy `.env.example` to `.env` at the repo root and fill in:
   - `SURFSHARK_WIREGUARD_PRIVATE_KEY` and `SURFSHARK_WIREGUARD_ADDRESSES` from step 1.
   - `SURFSHARK_SERVER_COUNTRIES`, such as `United States`, and `SURFSHARK_SERVER_CITIES`, such as `New York,Los Angeles`. Both take comma-separated lists, and gluetun picks a random server among the matches. Empty picks any server.
   - `LUMAVAULT_DOWNLOADER_HOME_IP`: your home public IP, from `curl https://api.ipify.org` with the VPN off.
   - `LUMAVAULT_HOST_IP`: the host as Docker sees it. Check with `docker run --rm alpine getent hosts host.docker.internal`.
   - `LUMAVAULT_DOWNLOADER_API_KEY`: leave it as `placeholder` for now. The key is created in the Portal, which only runs under `make dev`, so step 5 replaces it.
3. Start everything:

```bash
make dev
```

   Downloader and VPN logs are prefixed `[downloader]`. If the tunnel does not come up, the downloader does not start and `make dev` stops.

4. Check the public IP is a Surfshark address, not your home IP:

```bash
docker compose -f docker-compose.downloader.yml exec vpn wget -qO- http://127.0.0.1:8000/v1/publicip/ip
```

5. Give the downloader a real API key. Until then it logs failed claims and downloads nothing.
   1. Open the Portal. On a fresh database, finish first-run setup to create the Super-Admin.
   2. As the Super-Admin, create an API key of the Downloader kind at `/admin/api-keys`. It can reach only what the downloader needs.
   3. Put it in `.env` as `LUMAVAULT_DOWNLOADER_API_KEY`, then stop `make dev` with Ctrl-C and start it again.

Never commit `.env`.

## Play now relay

The relay lets a viewer watch a Play now title while it downloads. It listens on port 8081 inside the container, outside the tunnel. Under `make dev`, gluetun publishes that port on the host's loopback only (`RELAY_PORT`, default 8081). On a NAS, nothing is published: the web container reaches it as `vpn:8081` on the stack network and routes `relay.<domain>` to it.

- Every request needs a relay token for the job in its path, signed by the API with `LUMAVAULT_RELAY_SECRET`. Anything else gets 403. The downloader refuses to start without the secret; `make dev` sets a development one.
- The player's reads go first: while the player waits on a part, the rest of that file's download pauses.
- The relay never logs query strings, since they carry the token.
- After a Play now job finishes or is cancelled, its file stays for 6 hours, still holding its scratch space, then is deleted.

## Running it on its own

`docker compose -f docker-compose.downloader.yml up --build` starts only the VPN and the downloader, against an API and Gateway already running on the host. The binary itself refuses to start unless it can reach gluetun's control server and the tunnel is up, so running it outside this container setup does not work.

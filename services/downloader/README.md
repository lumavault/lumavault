# Cinema downloader

The downloader claims Cinema download jobs from the API, fetches each file over HTTPS or BitTorrent, converts it with ffmpeg, and stores it on the Storage Gateway.

All of its traffic goes through the Surfshark VPN. It runs inside the network of a [gluetun](https://github.com/qdm12/gluetun) container, so the WireGuard tunnel is its only way out. Only the API and Gateway on your host bypass the tunnel. If the tunnel drops, gluetun's firewall (the kill switch) blocks everything else, and the downloader stops claiming jobs until the tunnel is back. `make dev` does not start it.

## How the VPN is enforced

- The downloader shares gluetun's network, so it has no route of its own.
- gluetun allows one destination outside the tunnel: the host IP running the API and Gateway.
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
   - `SURFSHARK_SERVER_COUNTRIES`, such as `Netherlands`. Empty picks any server.
   - `LUMAVAULT_DOWNLOADER_HOME_IP`: your home public IP, from `curl https://api.ipify.org` with the VPN off.
   - `LUMAVAULT_HOST_IP`: the host as Docker sees it. Check with `docker run --rm alpine getent hosts host.docker.internal`.
   - `LUMAVAULT_DOWNLOADER_API_KEY`: create an API key in the Portal at `/admin/api-keys` (as a Super-Admin) and put it here.
3. Generate the stubs and start it, with the API and Gateway already running (`make dev`):

```bash
make proto
```

```bash
docker compose -f docker-compose.downloader.yml up -d --build
```

4. Check the public IP is a Surfshark address, not your home IP:

```bash
docker compose -f docker-compose.downloader.yml exec vpn wget -qO- http://127.0.0.1:8000/v1/publicip/ip
```

Logs: `docker compose -f docker-compose.downloader.yml logs -f downloader`. Never commit `.env`.

## Running outside Docker

`go run ./cmd/downloader` works only next to a running gluetun whose control server it can reach (`-vpn-control-url`), and it needs `LUMAVAULT_DOWNLOADER_HOME_IP`. Without the VPN it refuses to start.

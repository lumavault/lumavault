# Relay spike (LUM-155)

Throwaway prototypes for the Cinema Sources relay: a small server that downloads a video (BitTorrent or HTTP) to a temp folder and serves it to a video player as a normal seekable link while it is still downloading. This branch is never merged. Findings are in the Linear doc "C0 Relay Spike: Findings" in project 9. LumaVault Cinema Sources.

Everything here uses only legally free Blender open movies (Sintel, Big Buck Bunny). Everything listens on 127.0.0.1 only.

## What is here

- `go/`: relay in Go with anacrolix/torrent. Also has the on-the-fly MKV to MP4 rewrap endpoint.
- `go/cmd/slowserve/`: a local file server with byte ranges, a bandwidth cap, and a stall switch. Used to serve the MKV test file and to fake slow or stuck sources.
- `node/`: relay in Node with webtorrent. Same endpoints, no rewrap.
- `web/index.html`: test page. Each relay serves it at its root.
- `bench.sh`: one measurement run of one relay against one source.

Both relays expose the same endpoints:

- `GET /open?src=...` starts a download. `src` is a magnet link, a `.torrent` URL or file path, or any HTTP(S) URL that supports ranges. Returns the stream, status, and rewrap URLs as JSON.
- `GET /stream/{id}` serves the largest video file with HTTP 206 ranges. Reads block until the bytes arrive, and the region being read is fetched first.
- `GET /status/{id}` shows bytes downloaded, rate, peers, and which byte ranges are on disk.
- `GET /rewrap/{id}?t=SECONDS&audio=aac` (Go only) pipes the stream through ffmpeg into fragmented MP4 without re-encoding video. `audio=aac` re-encodes only the audio.

## Prerequisites

Go 1.27, Node 22 or newer, and ffmpeg on the PATH (for rewrap, the MKV test file, and `bench.sh`). Install Node packages once:

```bash
npm --prefix spikes/relay/node install
```

All commands below run from `spikes/relay/`.

## Run the Go relay

```bash
cd go && go run . -addr 127.0.0.1:8790
```

Open http://127.0.0.1:8790, pick a source, press "Open and play". Useful flags: `-rate 524288` caps downloads at 512 KiB/s, `-no-webseed` ignores the HTTP mirrors some torrents list so only real peers are used, `-dir PATH` keeps downloads in a folder you choose (default is a new folder under the OS temp dir, printed at startup).

## Run the Node relay

```bash
node node/relay.mjs --addr 127.0.0.1:8791
```

Open http://127.0.0.1:8791. Same flags: `--rate`, `--no-webseed`, `--dir`.

## The MKV test file and slow sources

Make a local MKV by remuxing Sintel (no re-encode), plus one with AC3 audio, which browsers cannot play:

```bash
mkdir -p media && curl -L -o media/sintel-2048-surround.mp4 https://archive.org/download/Sintel/sintel-2048-surround.mp4
```

```bash
ffmpeg -i media/sintel-2048-surround.mp4 -map 0:v:0 -map 0:a:0 -c copy media/sintel-2048-surround.mkv
```

```bash
ffmpeg -i media/sintel-2048-surround.mp4 -map 0:v:0 -map 0:a:0 -c:v copy -c:a ac3 -b:a 448k media/sintel-2048-ac3.mkv
```

Serve the folder (add `-rate 400000` to cap it at about 400 KB/s):

```bash
cd go && go run ./cmd/slowserve -dir ../media
```

The test page has presets for these files at http://127.0.0.1:8799. To fake a stuck source while something plays, freeze and unfreeze every response:

```bash
curl http://127.0.0.1:8799/stall
```

```bash
curl http://127.0.0.1:8799/resume
```

`media/` is gitignored. Never commit video files.

## Try the rewrap

Start the Go relay and slowserve, open the "local MKV" preset in the test page with "Rewrap to fragmented MP4" selected, and tick "Re-encode audio to AAC" for the AC3 file. Seeking in rewrap mode uses the Seek buttons, which restart ffmpeg at the new time. The native scrub bar does not work there, because the rewrapped stream has no length.

## Measure

```bash
./bench.sh go https://webtorrent.io/torrents/sintel.torrent
```

Arguments are `go` or `node`, a source, and an optional rate cap in bytes per second. `NO_WEBSEED=1` forces peers only, `WAIT_FULL=60` changes how long it waits for the whole file, and `KEEP_LOG=path` keeps the relay log. It reports open time, time to first decoded frame at 0, 700, and 300 seconds, peak memory, and disk use. ffmpeg stands in for the player: it reads the relay link with ranges like a video tag and decodes one frame. The test page shows the same numbers for a real browser under "First frame" and "Last seek".

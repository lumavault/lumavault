# Cinema ingest

A small tool that watches a downloads folder and adds new videos to the shared Cinema library. Run it on whichever machine holds the downloads. It talks to the API and the Storage Gateway like the Portal does, so it never needs the service key.

## What it does

- Checks the folder every minute. A subfolder, or a loose video with its subtitle files, is ready once nothing in it has changed for 2 minutes and no partial download (`.part`, `.!qB`, ...) is left.
- Converts each video to MP4. Video and audio that browsers already play are copied; the rest is re-encoded to H.264 and AAC. Sample clips are skipped.
- Uploads the MP4 as an unmatched shared-library file. The Cinema matcher then links it to a movie or episode.
- Extracts text subtitles (inside the video, or loose `.srt`, `.ass`, `.ssa`, `.vtt` files) to WebVTT and uploads them directly onto the new media file. Picture-based subtitles are skipped.
- If a subtitle upload fails transiently or is interrupted while quitting, only the remaining tracks are saved under `LUMAVAULT_SUBTITLE_DIR` and retried on later sweeps (alongside any folders archived by older runs). Stale folders whose media file was deleted are cleaned up automatically.
- Deletes each release once all its videos are in, and deletes anything else in the folder that has nothing to ingest. A video that fails stays where it is and is retried an hour later.

Everything inside the ingest folder is deleted after ingesting, so point it at a folder used only for this. Hidden files and folders are left alone.

## Setup

You need `ffmpeg` and `ffprobe` on the PATH (`brew install ffmpeg`).

Set these in the environment or in `apps/cinema/ingest/.env`:

| Variable                 | What it is                                                      |
| :----------------------- | :-------------------------------------------------------------- |
| `LUMAVAULT_API_URL`      | The API, for example `http://localhost:4000`.                   |
| `LUMAVAULT_GATEWAY_URL`  | The Storage Gateway, for example `http://localhost:8080`.       |
| `LUMAVAULT_INGEST_TOKEN` | A Super-Admin session token (below).                            |
| `LUMAVAULT_INGEST_DIR`   | The folder to watch.                                            |
| `LUMAVAULT_SUBTITLE_DIR` | Archive folder for retrying failed or previously archived subtitles. Must be outside the ingest folder. |

To get a token, sign in to the Portal as a Super-Admin, open the browser's developer tools, and copy the value of the `better-auth.session_token` cookie (it may be named `__Secure-better-auth.session_token`), then URL-decode it. The tool checks the session on every pass, which keeps it from expiring while idle. Long-lived API keys are tracked in LUM-143.

Then run:

```bash
pnpm --filter @lumavault/cinema-ingest start
```

In a terminal it shows a live view:

- Every release in the folder: still downloading, waiting for changes to stop (with a countdown), queued, being worked on, or failed (with its error and when it retries).
- For the video being worked on, its current step, with a progress bar while converting, hashing, and uploading.
- The last few events, and who it is signed in as.

Press `q` or Ctrl-C to quit. The bottom line says what quitting cancels:

- A conversion or upload in progress is stopped. The video stays in the folder and starts over next time.
- If the video is already being added to the library, that call finishes first, which takes a moment.
- If subtitles are uploading after the video is already in the library, the remaining tracks are saved under `LUMAVAULT_SUBTITLE_DIR` for the next run so the video is not re-uploaded.

When the output is not a terminal, for example piped to a file or run by a service manager, it prints plain log lines instead.

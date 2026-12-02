# D0 quality spike (LUM-156)

Throwaway scripts that sample add-on stream lists to see what quality hints the stream names carry. They fetch stream lists only and never download, stream, or play video. This branch is kept for reference and is never merged.

Findings live in Linear: "D0 Quality Spike: Findings" in project 9 (LumaVault Cinema Sources).

## Files

- `titles.ts` lists the 28 sampled titles: new and old movies, TV episodes, anime, and Indian titles, by IMDb ID.
- `collect.ts` loads each manifest and fetches the stream list for every title the add-on serves, through the add-on client in `apps/api/src/lib/addons/`. It also keeps the raw list, because the client drops fields the spike looks at.
- `analyze.ts` prints hint coverage, size and seeder spreads, a rough browser playability guess, and the places where the client's parsing disagrees with the spike's checks.

Results go to `spikes/quality/out/`, which is gitignored. They list third-party links, so keep them out of the repo.

## Rerun

From the repo root, after `pnpm install`:

```bash
pnpm --filter @lumavault/api exec tsx ../../spikes/quality/collect.ts ../../spikes/quality/out/raw.json https://dev.nebulawp.org/stremio/archive.org-addon/manifest.json https://torrentio.strem.fun/manifest.json
```

```bash
pnpm --filter @lumavault/api exec tsx ../../spikes/quality/analyze.ts ../../spikes/quality/out/raw.json --samples
```

Pass any other manifest links to `collect.ts` to sample different add-ons. It waits 1.5 seconds between requests.

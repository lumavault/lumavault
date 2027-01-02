import { Code } from '@connectrpc/connect'

// How long a claim or renewal holds a download job. The downloader renews every 15 seconds,
// so a crashed downloader's job goes back to the queue a couple of minutes later.
export const DOWNLOAD_LEASE_MS = 2 * 60 * 1000

// A downloader whose finished file was refused for space tries the upload again this often.
export const STORAGE_WAIT_RETRY_MS = 10 * 60 * 1000

// A job waiting for space this long ends unavailable, and the downloader deletes its file.
export const STORAGE_WAIT_LIMIT_MS = 24 * 60 * 60 * 1000

// Candidates a job tries before it is marked unavailable.
export const MAX_DOWNLOAD_ATTEMPTS = 3

// Lease expirations on one candidate before the sweep fails it, so a candidate that keeps crashing
// the downloader moves the job on. A couple below this ride out ordinary restarts. The count starts
// over while the downloader makes the job's quality copies.
export const MAX_LEASE_EXPIRATIONS = 3

// The attempt_failed error for a candidate failed for too many lease expirations.
export const LEASE_EXPIRED_ERROR = `Downloader stopped responding ${MAX_LEASE_EXPIRATIONS} times`

// Longest downloader error message kept on a job.
export const MAX_DOWNLOAD_ERROR_LENGTH = 1000

// Candidates a Play now claim hands out to race; the downloader keeps the fastest.
export const RACE_CANDIDATE_COUNT = 3

// The relay keeps a finished Play now file this long, so links keep working mid-film after the
// download finishes. It matches the relay link lifetime.
export const RELAY_KEEP_AFTER_FINISH_MS = 6 * 60 * 60 * 1000

// Play now viewing events (first frame and buffering spells) one viewer may store per job, so a
// bad client cannot flood the log. Reports past it store nothing.
export const MAX_PLAYBACK_EVENTS_PER_VIEWER = 200

// An upgraded title's old copy is released this long after the swap: the 6-hour read ticket
// lifetime, plus 5 minutes for a GetPlayback read that raced the swap.
export const REPLACED_COPY_RELEASE_DELAY_MS = (6 * 60 + 5) * 60 * 1000

// A re-download replaces the stored file only when their runtimes differ by at most this much,
// so a different cut of the title is refused.
export const REDOWNLOAD_RUNTIME_TOLERANCE_MS = 2 * 60 * 1000

// A finished download's planned copies count toward the library for at most this long, so copies
// the downloader lost stop holding room.
export const PENDING_COPIES_MS = 7 * 24 * 60 * 60 * 1000

// Why a re-download ends unavailable when its title no longer has a file to replace.
export const STORED_FILE_GONE_ERROR = 'the stored file is gone'

// Playing a library episode auto-queues this many aired episodes after it.
export const AUTO_QUEUE_EPISODES_AHEAD = 3

// Saving a series to My List auto-queues this many aired episodes from its start, and as many
// again after the last episode the viewer watched.
export const MY_LIST_EPISODES_QUEUED = 3

// A viewer's Requests page keeps finished requests this long after their job ends.
export const MY_FINISHED_REQUESTS_MS = 30 * 24 * 60 * 60 * 1000

// Finish errors the downloader retries, so the API keeps the uploads for the next try.
export const FINISH_RETRY_CODES: ReadonlySet<Code> = new Set([
  Code.Aborted,
  Code.Unavailable,
  Code.DeadlineExceeded,
  Code.ResourceExhausted,
])

// Leading bytes read to check a stereo fallback's codec and channels. The header of an audio
// object is under 1 KiB, plus any tags copied from its source.
export const STEREO_FALLBACK_HEAD_BYTES = 64 * 1024

// The viewer stats stream rereads its jobs and their places in line once its copy is this old,
// so with the 1 second push a change reaches the viewer within 5 seconds.
export const REQUEST_STATS_REFRESH_MS = 4_000

// Titles one GetRequestStatuses call or WatchRequestStats stream may ask about. Well above the
// longest season, since daily shows and long anime run past 100 episodes in one season.
export const MAX_STATUS_TARGETS = 1000

// Titles one status call looks up on TMDB at the same time, so a call about many titles outside
// the library cannot use up TMDB's rate limit for everyone.
export const ORIGINAL_LANGUAGE_LOOKUPS_AT_ONCE = 10

// ISO 639 code for a language nobody knows, listed for a stored track that does not say its own.
export const UNKNOWN_LANGUAGE = 'und'

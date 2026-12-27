package worker

import "time"

// DefaultCheckInterval is how often a running job checks whether its progress, stall flag, or
// step changed since its last report. The Play now screen polls every second, so a change
// reaches it within about two seconds.
const DefaultCheckInterval = time.Second

// speedWindow is how far back a job's current speed looks. Torrent bytes count only once a
// piece is checked, so they arrive in bursts; a long window smooths them.
const speedWindow = 10 * time.Second

// etaTimeConstant is how quickly the speed behind time left forgets older samples. Piece bursts
// and short swarm dips fade out, while a lasting change shows within a minute or two.
const etaTimeConstant = 45 * time.Second

// minAverageSpan is the shortest span the average speed divides by, so the first burst of bytes
// does not read as a huge speed.
const minAverageSpan = time.Second

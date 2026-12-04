package worker

import "time"

// DefaultCheckInterval is how often a running job checks whether its progress, stall flag, or
// step changed since its last report. The Play now screen polls every second, so a change
// reaches it within about two seconds.
const DefaultCheckInterval = time.Second

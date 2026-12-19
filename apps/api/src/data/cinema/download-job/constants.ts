// Re-downloads claimed at once, below the downloader's 6 slots so requests and upgrades always
// find room. The copy sweep's jobs will count against it too.
export const REDOWNLOAD_RUNNING_CAP = 2

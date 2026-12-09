// The disk check warns once free space drops below the reserve plus this share of the disk.
export const DISK_WARNING_PERCENT_OF_DISK = 10n

// The downloader counts as down after this long without asking for work or reporting progress.
export const DOWNLOADER_CONTACT_WINDOW_MS = 15 * 60 * 1000

// Status reasons show sizes in decimal gigabytes, the unit disk makers print on the box.
export const BYTES_PER_GB = 1_000_000_000

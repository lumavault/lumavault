// Formats a runtime in minutes as "1h 52m", or an empty string when unknown.
export function formatRuntime(minutes: number): string {
  if (minutes <= 0) {
    return ''
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) {
    return `${rest}m`
  }
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

// Short episode label such as "S1 E3".
export function episodeCode(seasonNumber: number, episodeNumber: number) {
  return `S${seasonNumber} E${episodeNumber}`
}

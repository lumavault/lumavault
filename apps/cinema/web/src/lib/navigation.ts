// Leaves the app for another origin, such as the Portal login. Kept here so tests can replace it.
export function goToUrl(url: string) {
  window.location.assign(url)
}

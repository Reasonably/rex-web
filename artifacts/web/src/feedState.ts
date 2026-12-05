// Last query string of the feed, so the back button of the viewer returns to the same filters.
let lastFeedSearch = '';

export function rememberFeedSearch(search: string): void {
  lastFeedSearch = search;
}

export function feedPath(): string {
  return `/${lastFeedSearch}`;
}

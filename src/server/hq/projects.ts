/** Only the repository slug crosses the connector; credentials, query and paths never do. */
export function githubRepo(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return;
  try {
    const url = new URL(raw);
    if (url.hostname.toLowerCase() !== 'github.com' || !['https:', 'http:'].includes(url.protocol)) return;
    const match = /^\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/?$/.exec(url.pathname);
    if (match) return `${match[1]}/${match[2].replace(/\.git$/, '')}`;
  } catch { /* Not a GitHub repository URL. */ }
}

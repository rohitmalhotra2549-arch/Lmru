/**
 * External URL handling — v1.5.
 *
 * A memory can carry a link, and a link can come from three places: the user
 * typing it, an imported file, or a restored backup. Only the first is
 * validated at the source. Rendering the other two straight into `href` is how
 * `javascript:` and `data:` payloads end up as clickable script — so every
 * anchor in the app goes through here first.
 *
 * Rules:
 *   · only `http:` and `https:` are ever returned;
 *   · a bare host (`example.com/x`) is upgraded to `https://`;
 *   · anything else — `javascript:`, `data:`, `file:`, `intent:`, a relative
 *     path, unparseable text — returns `null`, and the caller renders the text
 *     instead of a link. Nothing is silently rewritten to something else.
 */

export function safeExternalUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;

  // A colon before the first slash means a scheme — decide on it, and only
  // allow the two that a browser can safely open.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw);
  if (hasScheme && !/^https?:/i.test(raw)) return null;

  const withScheme = hasScheme ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.')) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Just the host, for the label under a saved link. `null` when unopenable. */
export function externalHost(value: string | null | undefined): string | null {
  const safe = safeExternalUrl(value);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

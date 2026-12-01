/**
 * Keeps post-sign-in redirects on this site. Accepts only a same-origin path
 * such as "/variants/abc/versions/def?x=1" and falls back to "/" otherwise.
 */
export function safeReturnPath(raw: string | null | undefined, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  // Reject control characters, which browsers may strip before resolving.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  let url: URL;
  try {
    url = new URL(raw, "https://rookery.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "https://rookery.invalid" || url.pathname.startsWith("//")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

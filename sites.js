// Which sites a task may use. "example.com" also covers its subdomains. "*" covers every
// public site; local and private addresses always have to be listed by name.

export function parseSites(text) {
  return text
    .split(/[\s,]+/)
    .map((site) => site.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, ""))
    .filter(Boolean);
}

function isLocal(host) {
  return (
    host === "localhost" ||
    !host.includes(".") ||
    /\.(localhost|local|internal|lan|home|arpa)$/.test(host) ||
    /^[\d.]+$/.test(host) || // the URL parser turns every IPv4 form into digits and dots
    host.startsWith("[")
  );
}

export function isAllowed(url, sites) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/\.$/, "");
  if (sites.some((site) => host === site || host.endsWith(`.${site}`))) return true;
  return sites.includes("*") && !isLocal(host);
}

// Claude may leave the scheme out: "example.com" means "https://example.com".
export function normalizeUrl(url) {
  return /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url) ? url : `https://${url}`;
}

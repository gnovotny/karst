/**
 * The bounded crawl of a running app, ported from emdash-build
 * `src/worker/public-site-audit.ts` (MIT, Cloudflare; see UPSTREAM.json and UPSTREAM-LICENSE).
 *
 * `fetchPage` is injected: `delivery.ssr` defaults off, so a plain fetch sees only the CSR shell.
 * Unlike upstream, a crawl that reaches its limit reports `truncation` and stays successful: an
 * app with more reachable links than the bound is not a broken app.
 */
const AUDIT_ORIGIN = "http://public-site.local";
const DEFAULT_MAX_ROUTES = 20;
const DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const IGNORED_PATH_PREFIXES = ["/__karst", "/@vite/", "/node_modules/"];

export function isCompletePublicHtml(html) {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/iu.exec(html);
  const visibleText = body?.[1]
    ?.replace(/<!--[^]*?-->/gu, "")
    .replace(/<(script|style|template|noscript)\b[^>]*>[^]*?<\/\1>/giu, "")
    .replace(/<[^>]+>/gu, "")
    .replace(/&(?:nbsp|#160|#x[aA]0);/giu, "")
    .trim();
  return Boolean(/<html\b/iu.test(html) && /<\/html>\s*$/iu.test(html) && visibleText);
}

function decodeHtmlAttribute(value) {
  return value.replace(/&(?:#(\d+)|#x([\da-f]+)|amp|quot|apos);/giu, (entity, decimal, hex) => {
    if (decimal) return String.fromCodePoint(Number(decimal));
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    return entity.toLowerCase() === "&amp;" ? "&" : entity.toLowerCase() === "&quot;" ? '"' : "'";
  });
}

function sitePath(href, fromPath, sameSiteOrigins) {
  let target;
  try {
    target = new URL(decodeHtmlAttribute(href), new URL(fromPath, AUDIT_ORIGIN));
  } catch {
    return undefined;
  }
  if (target.origin !== AUDIT_ORIGIN && !sameSiteOrigins.has(target.origin)) return undefined;
  if (IGNORED_PATH_PREFIXES.some((prefix) => target.pathname.startsWith(prefix))) {
    return undefined;
  }
  target.hash = "";
  return `${target.pathname}${target.search}`;
}

function extractSiteLinks(html, fromPath, sameSiteOrigins) {
  const links = [];
  const seen = new Set();
  const anchor = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;
  for (const match of html.matchAll(anchor)) {
    const path = sitePath(match[1] ?? match[2] ?? "", fromPath, sameSiteOrigins);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    links.push(path);
  }
  return links;
}

async function discard(response) {
  try {
    await response.body?.cancel();
  } catch {
    // An empty or error body may already be closed.
  }
}

/** Crawl from `/` through same-origin anchors, within the route and request bounds. */
export async function auditSite(fetchPage, options = {}) {
  const maxRoutes = options.maxRoutes ?? DEFAULT_MAX_ROUTES;
  const maxRequests = options.maxRequests ?? maxRoutes;
  const maxHtmlBytes = options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const sameSiteOrigins = new Set(options.sameSiteOrigins ?? []);
  const queue = ["/"];
  const queued = new Set(queue);
  const checked = new Set();
  const routes = new Set();
  const checkedPaths = [];
  const issues = [];
  let truncation = null;

  while (queue.length > 0 && truncation === null) {
    if (options.signal?.aborted) {
      truncation = { path: queue[0], reason: "aborted", detail: "The trial's deadline passed." };
      break;
    }
    if (checkedPaths.length >= maxRequests) {
      truncation = {
        path: queue[0],
        reason: "request-limit-exceeded",
        detail: `More than ${maxRequests} links were reachable.`,
      };
      break;
    }

    const requestedPath = queue.shift();
    if (checked.has(requestedPath)) continue;
    let currentPath = requestedPath;
    const redirects = new Set([currentPath]);
    let response;
    let externalRedirect = false;

    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      if (!checked.has(currentPath)) {
        checked.add(currentPath);
        checkedPaths.push(currentPath);
      }
      try {
        response = await fetchPage(currentPath);
      } catch (error) {
        issues.push({
          path: currentPath,
          reason: "request-failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        response = undefined;
        break;
      }

      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get("Location");
      if (!location) {
        issues.push({
          path: currentPath,
          reason: "redirect-missing-location",
          status: response.status,
        });
        await discard(response);
        response = undefined;
        break;
      }
      const redirectedPath = sitePath(location, currentPath, sameSiteOrigins);
      await discard(response);
      if (!redirectedPath) {
        externalRedirect = true;
        break;
      }
      if (redirects.has(redirectedPath)) {
        issues.push({ path: currentPath, reason: "redirect-loop" });
        response = undefined;
        break;
      }
      redirects.add(redirectedPath);
      currentPath = redirectedPath;
      if (redirectCount === maxRedirects) {
        issues.push({ path: requestedPath, reason: "too-many-redirects" });
        response = undefined;
      }
    }

    if (!response || externalRedirect) continue;
    if (!response.ok) {
      await discard(response);
      issues.push({
        path: requestedPath,
        reason: "http-status",
        status: response.status,
        ...(currentPath === requestedPath ? {} : { detail: `Redirected to ${currentPath}.` }),
      });
      continue;
    }

    const contentType = response.headers.get("Content-Type") ?? "";
    if (!contentType.toLowerCase().includes("text/html")) {
      if (requestedPath === "/") issues.push({ path: "/", reason: "non-html-root" });
      await discard(response);
      continue;
    }
    if (!routes.has(currentPath)) {
      if (routes.size >= maxRoutes) {
        truncation = {
          path: currentPath,
          reason: "route-limit-exceeded",
          detail: `More than ${maxRoutes} rendered routes were reachable.`,
        };
        await discard(response);
        break;
      }
      routes.add(currentPath);
    }

    const html = await response.text();
    if (new TextEncoder().encode(html).byteLength > maxHtmlBytes) {
      issues.push({
        path: currentPath,
        reason: "html-too-large",
        detail: `HTML exceeds ${maxHtmlBytes} bytes.`,
      });
      continue;
    }
    if (!html.trim()) {
      issues.push({ path: currentPath, reason: "empty-html" });
      continue;
    }
    if (!isCompletePublicHtml(html)) {
      issues.push({ path: currentPath, reason: "truncated-html" });
      continue;
    }
    for (const path of extractSiteLinks(html, currentPath, sameSiteOrigins)) {
      if (checked.has(path) || queued.has(path)) continue;
      queued.add(path);
      queue.push(path);
    }
  }

  return { success: issues.length === 0, checkedPaths, issues, truncation };
}

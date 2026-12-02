import { fetchIjamboSharePost, IJAMBO_OG_IMAGE_HEIGHT, IJAMBO_OG_IMAGE_WIDTH } from "../../server/ijamboShareData.js";

type Request = { headers: Record<string, string | string[] | undefined>; query: Record<string, string | string[] | undefined> };
type Response = { status: (code: number) => Response; setHeader: (key: string, value: string) => void; send: (body: string) => void; redirect: (code: number, url: string) => void };
const html = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function publicOrigin(req: Request): string {
  const hostValue = req.headers["x-forwarded-host"] || req.headers.host || "";
  const host = (Array.isArray(hostValue) ? hostValue[0] : hostValue).split(",")[0].trim().toLowerCase();
  if (/^[a-z0-9.-]+(?::\d+)?$/.test(host) && !/^(localhost|127\.|0\.0\.0\.0)/.test(host) && !host.endsWith(".onrender.com")) return `https://${host}`;
  for (const candidate of [process.env.PUBLIC_SITE_URL, process.env.FRONTEND_APP_URL]) {
    try {
      const parsed = new URL(String(candidate || ""));
      if (parsed.protocol === "https:" && !parsed.hostname.endsWith(".onrender.com")) return parsed.origin;
    } catch { /* try the next configured public origin */ }
  }
  const deploymentHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "meet-enihakole.vercel.app").replace(/^https?:\/\//i, "").split("/")[0];
  return `https://${deploymentHost}`;
}

function unavailableHtml(appUrl: string, id: string): string {
  const title = "This Ijambo is no longer available";
  const description = "This post may have been deleted or is no longer available.";
  const canonical = `${appUrl}/ijambo/${encodeURIComponent(id)}`;
  const image = `${appUrl}/og-default.png`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title><meta name="description" content="${html(description)}"><meta name="robots" content="noindex,nofollow"><meta property="og:type" content="article"><meta property="og:site_name" content="MEET ENIHAKOLE"><meta property="og:title" content="${html(title)}"><meta property="og:description" content="${html(description)}"><meta property="og:url" content="${html(canonical)}"><meta property="og:image" content="${html(image)}"><meta property="og:image:secure_url" content="${html(image)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${html(title)}"><meta name="twitter:description" content="${html(description)}"><meta name="twitter:image" content="${html(image)}"><link rel="canonical" href="${html(canonical)}"></head><body><main><h1>${html(title)}</h1><p>${html(description)}</p><a href="${html(appUrl)}">Open MEET ENIHAKOLE</a></main></body></html>`;
}

export default async function handler(req: Request, res: Response) {
  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const id = String(rawId || "").trim();
  if (!/^[a-zA-Z0-9_-]{2,100}$/.test(id)) return res.status(404).send("Post not found");

  // Both the legacy /share/ijambo/:id rewrite and the direct /api/ijambo/:id share URL
  // reach this function. Browsers are sent to the SPA; crawlers receive HTML metadata server-side.
  const viaShare = (Array.isArray(req.query.via) ? req.query.via[0] : req.query.via) === "share";
  const userAgent = String(Array.isArray(req.headers["user-agent"]) ? req.headers["user-agent"][0] : req.headers["user-agent"] || "");
  const looksLikeBrowser = /Mozilla\/5\.0/.test(userAgent) && /(Chrome|CriOS|Safari|Firefox|FxiOS|Edg|OPR)\//.test(userAgent);
  // WhatsApp's in-app browser UA contains "WhatsApp" as well as Chrome/Safari. Treat a
  // real browser signature as a visitor even when it is opened from a messaging app;
  // link-unfurling agents normally do not send a Mozilla browser signature.
  if (viaShare && looksLikeBrowser) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Vary", "User-Agent");
    res.redirect(302, `/ijambo/${encodeURIComponent(id)}`);
    return;
  }

  try {
    const hostValue = req.headers["x-forwarded-host"] || req.headers.host || "";
    const host = (Array.isArray(hostValue) ? hostValue[0] : hostValue).split(",")[0].trim();
    const result = await fetchIjamboSharePost(id, host);
    const appUrl = result?.appUrl || publicOrigin(req);
    if (!result) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
      res.setHeader("Vary", "User-Agent");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      return res.status(404).send(unavailableHtml(appUrl, id));
    }

    const { post } = result;
    // WhatsApp recommends a content title without appended site branding. Prefer a verse reference,
    // otherwise use the post's own message. The rendered image remains the actual portrait Ijambo card.
    const title = String(post.reference || post.caption || post.text || "Ijambo").replace(/\s+/g, " ").trim().slice(0, 120);
    const descriptionParts = [
      post.text,
      post.reference ? `— ${post.reference}` : "",
      post.caption && post.caption !== post.text ? post.caption : "",
      post.audio ? `Music: ${post.audio.title || ""}${post.audio.artist ? ` by ${post.audio.artist}` : ""}` : "",
    ].filter(Boolean);
    const description = descriptionParts.join(" · ").replace(/\s+/g, " ").trim().slice(0, 160);
    const versionValue = post.updatedAt ? new Date(post.updatedAt).getTime() : 0;
    const version = Number.isFinite(versionValue) && versionValue > 0 ? String(versionValue) : "1";
    // Match og:url to the versioned URL that was actually shared. This lets messaging
    // platforms treat an edited post as a new preview without changing its stable ID path.
    const canonical = `${appUrl}/api/ijambo/${encodeURIComponent(id)}?via=share&v=${version}`;
    const image = `${appUrl}/api/ijambo-image/${encodeURIComponent(id)}?v=${version}`;
    const safeTitle = html(title), safeDescription = html(description), safeCanonical = html(canonical), safeImage = html(image);

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("Vary", "User-Agent");
    res.setHeader("X-Robots-Tag", "index, follow");
    return res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><meta name="description" content="${safeDescription}"><meta property="og:type" content="article"><meta property="og:site_name" content="MEET ENIHAKOLE"><meta property="og:title" content="${safeTitle}"><meta property="og:description" content="${safeDescription}"><meta property="og:url" content="${safeCanonical}"><meta property="og:image" content="${safeImage}"><meta property="og:image:secure_url" content="${safeImage}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="${IJAMBO_OG_IMAGE_WIDTH}"><meta property="og:image:height" content="${IJAMBO_OG_IMAGE_HEIGHT}"><meta property="og:image:alt" content="${safeTitle}"><link rel="canonical" href="${safeCanonical}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${safeTitle}"><meta name="twitter:description" content="${safeDescription}"><meta name="twitter:image" content="${safeImage}"><meta name="twitter:url" content="${safeCanonical}"></head><body><main><h1>${safeTitle}</h1><p>${safeDescription}</p><a href="${safeCanonical}">Open Ijambo</a></main></body></html>`);
  } catch (error) {
    console.error("[ijambo-share] preview render failed", error instanceof Error ? error.message : "unknown");
    // Do not silently fall back to the static app thumbnail for a live post. A 503 makes a failed
    // backend lookup explicit and allows the crawler to retry when the API/database is available.
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "User-Agent");
    res.setHeader("Retry-After", "30");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    return res.status(503).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ijambo preview temporarily unavailable</title><meta name="robots" content="noindex,nofollow"></head><body><p>This Ijambo preview is temporarily unavailable. Please retry shortly.</p></body></html>`);
  }
}

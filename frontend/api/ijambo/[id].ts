import { fetchIjamboSharePost } from "../../server/ijamboRender.js";

type Request = { headers: Record<string, string | string[] | undefined>; query: Record<string, string | string[] | undefined> };
type Response = { status: (code: number) => Response; setHeader: (key: string, value: string) => void; send: (body: string) => void; redirect: (code: number, url: string) => void };
const html = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export default async function handler(req: Request, res: Response) {
  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const id = String(rawId || "").trim();
  if (!/^[a-zA-Z0-9_-]{2,100}$/.test(id)) return res.status(404).send("Post not found");
  // Shared links (/share/ijambo/<id>) always reach this function. Real browsers go straight into the app; WhatsApp and any other
  // link unfurler (anything that is not a normal browser, including an unknown or empty user agent) gets the post-specific preview page.
  const viaShare = (Array.isArray(req.query.via) ? req.query.via[0] : req.query.via) === "share";
  const userAgent = String(Array.isArray(req.headers["user-agent"]) ? req.headers["user-agent"][0] : req.headers["user-agent"] || "");
  const knownCrawler = /WhatsApp|facebookexternalhit|facebookcatalog|Facebot|meta-externalagent|meta-externalfetcher|Twitterbot|LinkedInBot|Slackbot|Slack-ImgProxy|TelegramBot|Discordbot|Googlebot|Applebot|SkypeUriPreview|Pinterest|redditbot|vkShare|Iframely|Signal|Viber|Mastodon|Embedly|bot|crawler|spider/i.test(userAgent);
  const looksLikeBrowser = /Mozilla\/5\.0/.test(userAgent) && /(Chrome|CriOS|Safari|Firefox|FxiOS|Edg|OPR)\//.test(userAgent);
  if (viaShare && looksLikeBrowser && !knownCrawler) {
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, `/ijambo/${encodeURIComponent(id)}`);
    return;
  }
  try {
    const hostValue = req.headers["x-forwarded-host"] || req.headers.host || "";
    const host = (Array.isArray(hostValue) ? hostValue[0] : hostValue).split(",")[0].trim();
    const result = await fetchIjamboSharePost(id, host);
    if (!result) return res.status(404).send("Post not found");
    const { post, appUrl } = result;
    const title = `${post.reference || "Ijambo"} · MEET ENIHAKOLE`;
    const music = post.audio ? ` · Music: ${post.audio.title || ""}${post.audio.artist ? ` by ${post.audio.artist}` : ""}` : "";
    const description = `${post.caption || post.text || "A message from MEET ENIHAKOLE"}${music}`.slice(0, 240);
    const url = viaShare ? `${appUrl}/share/ijambo/${encodeURIComponent(id)}` : `${appUrl}/ijambo/${encodeURIComponent(id)}`;
    const versionValue = post.updatedAt ? new Date(post.updatedAt).getTime() : 0;
    const version = Number.isFinite(versionValue) && versionValue > 0 ? String(versionValue) : "1";
    const image = `${appUrl}/api/ijambo-image/${encodeURIComponent(id)}?v=${version}`;
    const safeTitle = html(title), safeDescription = html(description), safeUrl = html(url), safeImage = html(image);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("Vary", "User-Agent");
    res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><meta name="description" content="${safeDescription}"><meta property="og:type" content="article"><meta property="og:site_name" content="MEET ENIHAKOLE"><meta property="og:title" content="${safeTitle}"><meta property="og:description" content="${safeDescription}"><meta property="og:url" content="${safeUrl}"><meta property="og:image" content="${safeImage}"><meta property="og:image:secure_url" content="${safeImage}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="720"><meta property="og:image:height" content="1280"><meta property="og:image:alt" content="${safeTitle}"><link rel="canonical" href="${safeUrl}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${safeTitle}"><meta name="twitter:description" content="${safeDescription}"><meta name="twitter:image" content="${safeImage}"></head><body><main><h1>${safeTitle}</h1><p>${safeDescription}</p><a href="${safeUrl}">Open Ijambo</a></main></body></html>`);
  } catch (error) {
    console.error("[ijambo-share] preview render failed", error instanceof Error ? error.message : "unknown");
    const configured = (process.env.PUBLIC_SITE_URL || process.env.FRONTEND_APP_URL || "").trim().replace(/\/+$/, "");
    const host = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "meet-enihakole.vercel.app").replace(/^https?:\/\//, "").split("/")[0];
    const reqHostRaw = req.headers["x-forwarded-host"] || req.headers.host || "";
    const reqHost = (Array.isArray(reqHostRaw) ? reqHostRaw[0] : reqHostRaw).split(",")[0].trim().toLowerCase();
    const appUrl = /^[a-z0-9.-]+(?::\d+)?$/.test(reqHost) && !/^(localhost|127\.|0\.0\.0\.0)/.test(reqHost) ? `https://${reqHost}` : /^https:\/\//i.test(configured) ? configured : `https://${host}`;
    const title = "MEET ENIHAKOLE · Ijambo";
    const description = "A word of faith shared by the MEET ENIHAKOLE community.";
    // Even when the post data could not be read this time, point at the post-specific image (it is rendered again on its own request) instead of the static logo.
    const image = `${appUrl}/api/ijambo-image/${encodeURIComponent(id)}`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title><meta name="description" content="${html(description)}"><meta property="og:type" content="website"><meta property="og:site_name" content="MEET ENIHAKOLE"><meta property="og:title" content="${html(title)}"><meta property="og:description" content="${html(description)}"><meta property="og:image" content="${html(image)}"><meta property="og:image:secure_url" content="${html(image)}"><meta property="og:image:width" content="720"><meta property="og:image:height" content="1280"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${html(title)}"><meta name="twitter:description" content="${html(description)}"><meta name="twitter:image" content="${html(image)}"></head><body><main><h1>${html(title)}</h1><p>${html(description)}</p><a href="${html(`${appUrl}/ijambo/${encodeURIComponent(id)}`)}">Open Ijambo</a></main></body></html>`);
  }
}

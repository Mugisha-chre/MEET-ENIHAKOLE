import { fetchIjamboSharePost } from "../../server/ijamboRender.js";

type Request = { headers: Record<string, string | string[] | undefined>; query: Record<string, string | string[] | undefined> };
type Response = { status: (code: number) => Response; setHeader: (key: string, value: string) => void; send: (body: string) => void };
const html = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export default async function handler(req: Request, res: Response) {
  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const id = String(rawId || "").trim();
  if (!/^[a-zA-Z0-9_-]{2,100}$/.test(id)) return res.status(404).send("Post not found");
  try {
    const hostValue = req.headers["x-forwarded-host"] || req.headers.host || "";
    const host = (Array.isArray(hostValue) ? hostValue[0] : hostValue).split(",")[0].trim();
    const result = await fetchIjamboSharePost(id, host);
    if (!result) return res.status(404).send("Post not found");
    const { post, appUrl } = result;
    const title = `${post.reference || "Ijambo"} · MEET ENIHAKOLE`;
    const description = (post.caption || post.text || "A message from MEET ENIHAKOLE").slice(0, 240);
    const url = `${appUrl}/ijambo/${encodeURIComponent(id)}`;
    const image = `${appUrl}/api/ijambo-image/${encodeURIComponent(id)}`;
    const safeTitle = html(title), safeDescription = html(description), safeUrl = html(url), safeImage = html(image);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, s-maxage=90, stale-while-revalidate=300");
    res.setHeader("Vary", "User-Agent");
    res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><meta name="description" content="${safeDescription}"><meta property="og:type" content="article"><meta property="og:site_name" content="MEET ENIHAKOLE"><meta property="og:title" content="${safeTitle}"><meta property="og:description" content="${safeDescription}"><meta property="og:url" content="${safeUrl}"><meta property="og:image" content="${safeImage}"><meta property="og:image:secure_url" content="${safeImage}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1080"><meta property="og:image:height" content="1350"><meta property="og:image:alt" content="${safeTitle}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${safeTitle}"><meta name="twitter:description" content="${safeDescription}"><meta name="twitter:image" content="${safeImage}"></head><body><main><h1>${safeTitle}</h1><p>${safeDescription}</p><a href="${safeUrl}">Open Ijambo</a></main></body></html>`);
  } catch (error) {
    console.error("[ijambo-share] preview render failed", error instanceof Error ? error.message : "unknown");
    return res.status(503).send("This Ijambo preview is temporarily unavailable.");
  }
}

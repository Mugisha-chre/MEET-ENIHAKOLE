import { fetchIjamboSharePost } from "../../server/ijamboShareData.js";
import { renderIjamboPng } from "../../server/ijamboRender.js";

type Request = { headers: Record<string, string | string[] | undefined>; query: Record<string, string | string[] | undefined> };
type Response = { status: (code: number) => Response; setHeader: (key: string, value: string) => void; send: (body: Buffer | string) => void };

export default async function handler(req: Request, res: Response) {
  const rawId = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  const id = String(rawId || "").trim();
  if (!/^[a-zA-Z0-9_-]{2,100}$/.test(id)) return res.status(404).send("Not found");
  try {
    const hostValue = req.headers["x-forwarded-host"] || req.headers.host || "";
    const host = (Array.isArray(hostValue) ? hostValue[0] : hostValue).split(",")[0].trim();
    const result = await fetchIjamboSharePost(id, host);
    if (!result) {
      res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
      return res.status(404).send("Not found");
    }
    const png = renderIjamboPng(result.post);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Length", String(png.length));
    res.setHeader("Content-Disposition", `inline; filename="ijambo-${id}.png"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The image URL includes the post's updatedAt timestamp. That makes a changed card a new immutable asset,
    // while the unversioned endpoint remains short-lived for old clients and manually tested URLs.
    const hasVersion = Boolean(Array.isArray(req.query.v) ? req.query.v[0] : req.query.v);
    res.setHeader("Cache-Control", hasVersion ? "public, max-age=31536000, immutable" : "public, max-age=0, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).send(png);
  } catch (error) {
    console.error("[ijambo-image] render failed", error instanceof Error ? error.message : "unknown");
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).send("Image temporarily unavailable");
  }
}

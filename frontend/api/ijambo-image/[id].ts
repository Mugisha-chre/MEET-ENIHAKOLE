import { fetchIjamboSharePost, renderIjamboPng } from "../../server/ijamboRender.js";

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
    if (!result) return res.status(404).send("Not found");
    const png = renderIjamboPng(result.post);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Length", String(png.length));
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=31536000, stale-while-revalidate=604800");
    return res.status(200).send(png);
  } catch (error) {
    console.error("[ijambo-image] render failed", error instanceof Error ? error.message : "unknown");
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).send("Image temporarily unavailable");
  }
}

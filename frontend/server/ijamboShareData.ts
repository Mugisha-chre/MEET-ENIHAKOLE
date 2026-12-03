export type ShareTextLayer = {
  id?: string; type?: "text" | "circle" | "rectangle" | "square"; source?: "reference" | "caption" | "tags";
  text?: string; x?: number; y?: number; scale?: number; rotation?: number;
  shapeWidth?: number; shapeHeight?: number; shapeOpacity?: number;
  style?: { fontFamily?: string; fontSize?: number; color?: string; align?: string; weight?: string };
};

export type SharePost = {
  id: string; text?: string; reference?: string; caption?: string; backgroundId?: string;
  layers?: ShareTextLayer[]; creatorName?: string; updatedAt?: string | Date;
  audio?: { title?: string; artist?: string };
};

// Social-preview artwork is a 3:4 portrait (the shape of Instagram's large link cards) so WhatsApp chats AND
// WhatsApp Status show it as a large card instead of a small thumbnail.
export const IJAMBO_OG_IMAGE_WIDTH = 480;
export const IJAMBO_OG_IMAGE_HEIGHT = 640;

export async function fetchIjamboSharePost(id: string, requestHost?: string): Promise<{ post: SharePost; appUrl: string } | null> {
  // These preview functions run on Vercel, not on the Render API service. Use the known
  // production API as a fallback so a missing Vercel env var cannot make crawlers fall
  // through to index.html's generic Meet Enihakole metadata.
  const configuredApiUrl = (process.env.BACKEND_API_URL || process.env.API_PUBLIC_URL || "https://meet-enihakole-api.onrender.com/api")
    .trim().replace(/\/+$/, "");
  const normalizedApiUrl = configuredApiUrl.endsWith("/api") ? configuredApiUrl : `${configuredApiUrl}/api`;
  let parsedApiUrl: URL;
  try { parsedApiUrl = new URL(normalizedApiUrl); }
  catch { throw new Error("The configured BACKEND_API_URL is not a valid absolute URL."); }
  if (parsedApiUrl.protocol !== "https:" && parsedApiUrl.hostname !== "localhost" && parsedApiUrl.hostname !== "127.0.0.1") {
    throw new Error("BACKEND_API_URL must use HTTPS in production.");
  }
  const apiUrl = normalizedApiUrl;
  // A sleeping free-tier API can need a moment to wake up, so retry once before treating the preview as unavailable.
  let data: { post?: SharePost } | null = null;
  let lastError: unknown = null;
  for (const timeout of [7000, 7000]) {
    try {
      const response = await fetch(`${apiUrl}/ijambo/${encodeURIComponent(id)}/share-data`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeout) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`share-data ${response.status}`);
      data = await response.json() as { post?: SharePost };
      break;
    } catch (error) { lastError = error; }
  }
  if (!data) throw lastError instanceof Error ? lastError : new Error("share-data unavailable");
  if (!data.post) return null;
  const configuredSiteUrl = (process.env.PUBLIC_SITE_URL || process.env.FRONTEND_APP_URL || "").trim().replace(/\/+$/, "");
  const siteUrl = /^https:\/\//i.test(configuredSiteUrl) ? configuredSiteUrl : "";
  const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "meet-enihakole.vercel.app").replace(/^https?:\/\//, "").split("/")[0];
  // Prefer the host the crawler actually used so image and canonical URLs do not need a cross-domain redirect.
  const cleanHost = String(requestHost || "").trim().toLowerCase();
  const requestUrl = /^[a-z0-9.-]+(?::\d+)?$/.test(cleanHost) && !/^(localhost|127\.|0\.0\.0\.0)/.test(cleanHost) && !cleanHost.endsWith(".onrender.com") ? `https://${cleanHost}` : "";
  const appUrl = requestUrl || siteUrl || `https://${vercelHost}`;
  return { post: data.post, appUrl };
}

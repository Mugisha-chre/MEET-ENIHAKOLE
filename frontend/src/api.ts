import type { JoinSession, Meeting, PrivateConversationSummary, PrivateMessage, User } from "./types";

const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:4000/api").replace(/\/$/, "");
// Two routes to the same backend: the Vercel proxy (/backend/api) and the direct Render URL. If one hangs on a carrier
// (for example Airtel), requests automatically switch to the other and remember the one that worked.
const FALLBACK_API_BASE = API_BASE.startsWith("/")
  ? String(import.meta.env.VITE_API_FALLBACK_URL || "https://meet-enihakole.onrender.com/api").replace(/\/$/, "")
  : "";
const API_BASES = FALLBACK_API_BASE ? [API_BASE, FALLBACK_API_BASE] : [API_BASE];
let preferredBase = 0;
const AUTH_KEY = "meet-enihakole-auth-token";
const GUEST_AUTH_KEY = "meet-enihakole-guest-token";
const GUEST_PROFILE_KEY = "meet-enihakole-guest-profile";

/** Origin of the API host (without /api), used for the realtime socket. */
export function getSocketOrigin(): string {
  // When the API is reached through the Vercel proxy (VITE_API_URL=/backend/api) the socket stays on the same origin too.
  if (API_BASE.startsWith("/")) return window.location.origin;
  return API_BASE.replace(/\/api$/, "");
}
export function getSocketPath(): string {
  return API_BASE.startsWith("/") ? `${API_BASE.replace(/\/api$/, "")}/socket.io` : "/socket.io";
}
/** Vercel proxies cannot upgrade to WebSocket, so proxied mode uses long-polling only. */
export function getSocketTransports(): ("websocket" | "polling")[] {
  return API_BASE.startsWith("/") ? ["polling"] : ["websocket", "polling"];
}

export function getAuthToken(): string | null {
  return localStorage.getItem(AUTH_KEY) || sessionStorage.getItem(GUEST_AUTH_KEY);
}

export function getRegisteredAuthToken(): string | null {
  return localStorage.getItem(AUTH_KEY);
}

export function saveAuthToken(token: string): void {
  localStorage.setItem(AUTH_KEY, token);
  sessionStorage.removeItem(GUEST_AUTH_KEY);
  sessionStorage.removeItem(GUEST_PROFILE_KEY);
  // Ask the browser not to evict the sign-in: people stay signed in until they log out themselves.
  try { void navigator.storage?.persist?.(); } catch { /* Best effort. */ }
}

const KNOWN_EMAIL_KEY = "meet-enihakole-known-email";
/** Email of the last account that signed in on this device. Survives logout so the sheet offers "Continue with email". */
export function getKnownEmail(): string {
  try { return localStorage.getItem(KNOWN_EMAIL_KEY) || ""; } catch { return ""; }
}
export function rememberKnownEmail(email: string): void {
  try { if (email) localStorage.setItem(KNOWN_EMAIL_KEY, email.trim().toLowerCase()); } catch { /* Best effort. */ }
}

export function saveGuestAuthToken(token: string, profile: { guestId: string; displayName: string; meetingSlug: string }): void {
  sessionStorage.setItem(GUEST_AUTH_KEY, token);
  sessionStorage.setItem(GUEST_PROFILE_KEY, JSON.stringify(profile));
}

export function getGuestProfile(meetingSlug?: string): { guestId: string; displayName: string; meetingSlug: string } | null {
  try {
    const value = sessionStorage.getItem(GUEST_PROFILE_KEY);
    if (!value) return null;
    const parsed = JSON.parse(value) as { guestId?: unknown; displayName?: unknown; meetingSlug?: unknown };
    if (typeof parsed.guestId !== "string" || typeof parsed.displayName !== "string" || typeof parsed.meetingSlug !== "string") return null;
    if (meetingSlug && parsed.meetingSlug !== meetingSlug) return null;
    return { guestId: parsed.guestId, displayName: parsed.displayName, meetingSlug: parsed.meetingSlug };
  } catch { return null; }
}

export function clearAuthToken(): void {
  localStorage.removeItem(AUTH_KEY);
  sessionStorage.removeItem(GUEST_AUTH_KEY);
  sessionStorage.removeItem(GUEST_PROFILE_KEY);
}

export interface MeetingNotesPayload {
  title: string;
  contentHtml: string;
  revision: number;
  updatedAt: string | null;
  updatedByName: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

// Wakes a sleeping API host in the background so the first real request is not the one that waits for it.
export function warmServer(): void {
  try {
    void fetch(`${API_BASE.replace(/\/api$/, "")}/health`, { mode: "no-cors", cache: "no-store" }).catch(() => { /* Best effort only. */ });
  } catch { /* Best effort only. */ }
}

/**
 * Request pipeline: every call goes through a small queue so a burst (many people joining, chatting and loading notes at the
 * same moment) is sent a few at a time instead of all at once, identical in-flight GETs are shared, and a busy server
 * (429/502/503/504) is retried quietly with back-off, so people never see a "Too many requests" error.
 */
const MAX_PARALLEL_REQUESTS = 20;
const MAX_ATTEMPTS = 6;
let activeRequests = 0;
const waitingRequests: Array<() => void> = [];
const inFlightGets = new Map<string, Promise<unknown>>();
const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function acquireRequestSlot(): Promise<void> {
  if (activeRequests < MAX_PARALLEL_REQUESTS) { activeRequests += 1; return Promise.resolve(); }
  return new Promise((resolve) => waitingRequests.push(() => { activeRequests += 1; resolve(); }));
}
function releaseRequestSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  waitingRequests.shift()?.();
}
function retryDelayMs(response: Response | null, attempt: number): number {
  const header = response?.headers.get("Retry-After");
  const seconds = header ? Number(header) : NaN;
  const base = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 20) * 1000 : Math.min(500 * 2 ** attempt, 8000);
  return base + Math.random() * 400; // jitter keeps a crowd from retrying at the same instant
}
const isIdempotent = (method: string) => method === "GET" || method === "HEAD" || method === "PUT" || method === "DELETE";

async function sendWithRetry<T>(path: string, init: RequestInit, headers: Headers): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  let lastStatus = 0;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let response: Response | null = null;
    await acquireRequestSlot();
    // A connection that is silently dropped by a carrier never errors, so every attempt has a time limit and then tries again (on the other route).
    const baseIndex = (preferredBase + Math.floor(attempt / 2)) % API_BASES.length;
    const timeoutMs = method === "GET" || method === "HEAD" ? (attempt < 2 ? 9_000 : 15_000) : 60_000;
    const controller = new AbortController();
    const outer = init.signal;
    const forwardAbort = () => controller.abort();
    if (outer) { if (outer.aborted) controller.abort(); else outer.addEventListener("abort", forwardAbort, { once: true }); }
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      response = await fetch(`${API_BASES[baseIndex]}${path}`, { ...init, headers, signal: controller.signal });
      preferredBase = baseIndex;
    } catch {
      response = null;
    } finally {
      window.clearTimeout(timer);
      outer?.removeEventListener("abort", forwardAbort);
      releaseRequestSlot();
    }
    if (!response) {
      // Network error: retry safe calls (and sends that never reached the server) a few times before giving up.
      if (attempt < 2 || (isIdempotent(method) && attempt < MAX_ATTEMPTS - 1)) { await sleep(retryDelayMs(null, attempt)); continue; }
      throw new Error("We could not reach the server. Check your connection and try again.");
    }
    lastStatus = response.status;
    // 429 is always safe to retry (the request was refused before it ran); gateway errors only for idempotent calls.
    const retryable = response.status === 429 || (isIdempotent(method) && [502, 503, 504].includes(response.status));
    if (retryable && attempt < MAX_ATTEMPTS - 1) { await sleep(retryDelayMs(response, attempt)); continue; }
    const payload = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) {
      const busy = response.status === 429;
      throw new ApiError(busy ? "The server is busy for a moment. Please try again." : payload.error || `Request failed (${response.status}).`, response.status);
    }
    return payload as T;
  }
  throw new ApiError("The server is busy for a moment. Please try again.", lastStatus || 429);
}

function request<T>(path: string, init: RequestInit = {}, accessToken?: string): Promise<T> {
  const token = accessToken || getAuthToken();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const method = (init.method || "GET").toUpperCase();
  if (method !== "GET") return sendWithRetry<T>(path, init, headers);
  // Identical GETs that are already on their way share one network call.
  const key = `${token || ""}|${path}`;
  const existing = inFlightGets.get(key);
  if (existing) return existing as Promise<T>;
  const pending = sendWithRetry<T>(path, init, headers).finally(() => { inFlightGets.delete(key); });
  inFlightGets.set(key, pending);
  return pending;
}

export const api = {
  googleSignIn: (credential: string) =>
    request<{ token: string; user: User }>("/auth/google", { method: "POST", body: JSON.stringify({ credential }) }),
  requestEmailLink: (email: string, pollSecret: string) =>
    request<{ success: boolean; isNewUser: boolean; expiresInSeconds: number; message: string }>("/auth/register/request-link", { method: "POST", body: JSON.stringify({ email, pollSecret }) }),
  verifyEmailLink: (token: string) =>
    request<{ token: string; user: User; isNewUser?: boolean; email?: string } | { needsProfile: true; ticket: string; email: string }>("/auth/register/verify-link", { method: "POST", body: JSON.stringify({ token }) }),
  emailLinkStatus: (email: string, pollSecret: string) =>
    request<{ status: "waiting" } | { status: "approved"; token: string; user: User }>("/auth/register/link-status", { method: "POST", body: JSON.stringify({ email, pollSecret }) }),
  completeEmailSignup: (email: string, ticket: string, fullName: string) =>
    request<{ token: string; user: User; isNewUser: boolean }>("/auth/register/complete", { method: "POST", body: JSON.stringify({ email, ticket, fullName }) }),
  me: () => request<{ user: User; token?: string }>("/auth/me"),
  updateProfile: (fullName: string) => request<{ user: User }>("/auth/profile", { method: "PATCH", body: JSON.stringify({ fullName }) }),
  uploadProfilePicture: (dataUrl: string, accessToken?: string) => request<{ user: User }>("/auth/profile-picture", { method: "POST", body: JSON.stringify({ dataUrl }) }, accessToken),
  sessionHeartbeat: () => request<{ success: boolean }>("/auth/session-heartbeat", { method: "POST" }),
  logout: () => request<{ success: boolean }>("/auth/logout", { method: "POST" }),
  ijamboFeed: (page = 1, limit = 10) => request<{ posts: any[]; pagination: { page: number; limit: number; total: number; totalPages: number } }>(`/ijambo?page=${page}&limit=${limit}`),
  ijamboPost: (id: string) => request<{ post: any }>(`/ijambo/${encodeURIComponent(id)}`),
  ijamboCreatePost: (input: Record<string, unknown>) => request<{ post: any }>("/ijambo", { method: "POST", body: JSON.stringify(input) }),
  ijamboUpdatePost: (id: string, input: Record<string, unknown>) => request<{ post: any }>(`/ijambo/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  ijamboDeletePost: (id: string) => request<{ success: boolean }>(`/ijambo/${encodeURIComponent(id)}`, { method: "DELETE" }),
  ijamboLike: (id: string) => request<{ likeCount: number; likedByMe: boolean }>(`/ijambo/${encodeURIComponent(id)}/like`, { method: "POST" }),
  ijamboUnlike: (id: string) => request<{ likeCount: number; likedByMe: boolean }>(`/ijambo/${encodeURIComponent(id)}/like`, { method: "DELETE" }),
  ijamboAudioLibrary: (search = "", category = "", sort = "popular", page = 1, filters: { genre?: string; mood?: string; favorites?: boolean } = {}) => { const params = new URLSearchParams({ search, category, sort, page: String(page), limit: "20" }); if (filters.genre) params.set("genre", filters.genre); if (filters.mood) params.set("mood", filters.mood); if (filters.favorites) params.set("favorites", "true"); return request<any>(`/ijambo-audio?${params.toString()}`); },
  ijamboAudioTrack: (id: string) => request<{ track: any; limits?: { minClipSeconds: number; maxClipSeconds: number } }>(`/ijambo-audio/${encodeURIComponent(id)}`),
  ijamboAudioFavorite: (id: string) => request<{ isStarred: boolean }>(`/ijambo-audio/${encodeURIComponent(id)}/favorite`, { method: "POST" }),
  ijamboAudioUnfavorite: (id: string) => request<{ isStarred: boolean }>(`/ijambo-audio/${encodeURIComponent(id)}/favorite`, { method: "DELETE" }),
  adminSetIjamboPermission: (id: string, allowed: boolean) => request<{ success: boolean; user: { id: string; canCreateIjambo: boolean } }>(`/admin/users/${encodeURIComponent(id)}/ijambo-permission`, { method: "PATCH", body: JSON.stringify({ allowed }) }),
  adminIjamboAudio: () => request<{ tracks: any[] }>("/ijambo-audio/manage"),
  adminIjamboUploadSignature: () => request<{ cloudName: string; apiKey: string; timestamp: number; folder: string; signature: string; uploadUrl: string }>("/ijambo-audio/upload-signature", { method: "POST", body: "{}" }),
  adminFinalizeIjamboAudio: (input: { filename: string; publicId: string; coverDataUrl?: string; metadata: Record<string, unknown> }) => request<{ track: any }>("/ijambo-audio/finalize", { method: "POST", body: JSON.stringify(input) }),
  adminUploadIjamboAudio: (input: { filename: string; dataUrl: string; coverDataUrl?: string; metadata: Record<string, unknown> }) => request<{ track: any }>("/ijambo-audio", { method: "POST", body: JSON.stringify(input) }),
  adminUpdateIjamboAudio: (id: string, input: Record<string, unknown>) => request<{ track: any }>(`/ijambo-audio/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }),
  adminDeleteIjamboAudio: (id: string) => request<{ success: boolean; existingPostsKeepAudio: boolean }>(`/ijambo-audio/${encodeURIComponent(id)}`, { method: "DELETE" }),
  myMeetings: () => request<{ meetings: Meeting[] }>("/meetings/mine"),
  publicMeetings: () => request<{ meetings: Meeting[] }>("/meetings/public"),
  meeting: (slug: string) => request<{ meeting: Meeting }>(`/meetings/${encodeURIComponent(slug)}`),
  uploadMeetingThumbnail: (dataUrl: string) => request<{ secureUrl: string; publicId?: string }>("/meetings/thumbnail-upload", {
    method: "POST",
    body: JSON.stringify({ dataUrl }),
  }),
  createMeeting: (input: {
    title: string;
    description: string;
    startsAt: string;
    durationMinutes: number;
    timezone: string;
    meetingType: "meeting" | "prayer";
    thumbnailUrl: string;
  }) => request<{ meeting: Meeting; shareUrl: string }>("/meetings", { method: "POST", body: JSON.stringify(input) }),
  updateMeeting: (slug: string, input: { title: string; description: string; startsAt: string; durationMinutes: number; thumbnailUrl: string }) =>
    request<{ meeting: Meeting }>(`/meetings/${encodeURIComponent(slug)}`, { method: "PATCH", body: JSON.stringify(input) }),
  guestSession: (slug: string, displayName: string) => request<{ token: string; guestId: string; displayName: string; isGuest: true }>(`/meetings/${encodeURIComponent(slug)}/guest-session`, { method: "POST", body: JSON.stringify({ displayName }) }),
  join: (slug: string) =>
    request<Omit<JoinSession, "audio" | "video">>(`/meetings/${encodeURIComponent(slug)}/token`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  endMeeting: (slug: string) => request<{ meeting: Meeting }>(`/meetings/${encodeURIComponent(slug)}/end`, { method: "POST" }),
  cancelMeeting: (slug: string) => request<{ meeting: Meeting }>(`/meetings/${encodeURIComponent(slug)}/cancel`, { method: "POST" }),
  registerParticipantProfile: (slug: string, identity: string) =>
    request<{ success: boolean }>(`/meetings/${encodeURIComponent(slug)}/participant-profile`, { method: "POST", body: JSON.stringify({ identity }) }),
  leaveParticipantProfile: (slug: string, identity: string) =>
    request<{ success: boolean }>(`/meetings/${encodeURIComponent(slug)}/participant-leave`, { method: "POST", body: JSON.stringify({ identity }) }),
  moderateParticipant: (slug: string, identity: string, action: "mute-mic" | "disable-camera" | "remove" | "ban" | "request-unmute" | "request-camera") =>
    request<{ success: boolean; action: string; message: string; removedSessions?: number }>(`/meetings/${encodeURIComponent(slug)}/moderation`, {
      method: "POST", body: JSON.stringify({ identity, action }),
    }),
  bibleVerses: (slug: string) => request<{ verses: Array<{ id: string; reference: string; text: string }>; songs?: Array<{ id: string; reference: string; text: string }>; presenters: Array<{ userId: string; email: string; displayName: string }>; activeVerse: { id: string; reference: string; text: string; kind?: "bible" | "song" } | null; isHost: boolean; isPresenter: boolean }>(`/meetings/${encodeURIComponent(slug)}/bible`),
  saveBibleVerses: (slug: string, verses: Array<{ reference: string; text: string }>, songs?: Array<{ reference: string; text: string }>) => request<{ verses: Array<{ id: string; reference: string; text: string }>; songs?: Array<{ id: string; reference: string; text: string }>; activeVerse: { id: string; reference: string; text: string; kind?: "bible" | "song" } | null }>(`/meetings/${encodeURIComponent(slug)}/bible`, { method: "PUT", body: JSON.stringify(songs ? { songs } : { verses }) }),
  setBiblePresenter: (slug: string, email: string, allowed: boolean) => request<{ presenters: Array<{ userId: string; email: string; displayName: string }> }>(`/meetings/${encodeURIComponent(slug)}/bible/permission`, { method: "PATCH", body: JSON.stringify({ email, allowed }) }),
  setBiblePresenterByUserId: (slug: string, userId: string, allowed: boolean) => request<{ presenters: Array<{ userId: string; email: string; displayName: string }> }>(`/meetings/${encodeURIComponent(slug)}/bible/permission`, { method: "PATCH", body: JSON.stringify({ userId, allowed }) }),
  displayBibleVerse: (slug: string, verseId: string | null, custom?: { id?: string; reference: string; text: string }, kind?: "bible" | "song") => request<{ activeVerse: { id: string; reference: string; text: string; kind?: "bible" | "song" } | null }>(`/meetings/${encodeURIComponent(slug)}/bible/display`, { method: "POST", body: JSON.stringify(custom ? { custom, kind } : { verseId, kind }) }),
  meetingNotes: (slug: string) => request<{ note: MeetingNotesPayload }>(`/meetings/${encodeURIComponent(slug)}/notes`),
  saveMeetingNotes: (slug: string, input: { title: string; contentHtml: string; expectedRevision: number; force?: boolean }) =>
    request<{ note: MeetingNotesPayload }>(`/meetings/${encodeURIComponent(slug)}/notes`, { method: "PUT", body: JSON.stringify(input) }),
  privateConversations: (slug: string) =>
    request<{ conversations: PrivateConversationSummary[] }>(`/meetings/${encodeURIComponent(slug)}/private-conversations`),
  privateMessages: (slug: string, otherUserId: string) =>
    request<{ messages: PrivateMessage[] }>(`/meetings/${encodeURIComponent(slug)}/private-messages/${encodeURIComponent(otherUserId)}`),
  startRecording: (slug: string) => request<{ recording: { id: string; status: string; consents: Array<{ displayName: string; decision: string }> } }>(`/meetings/${encodeURIComponent(slug)}/recording/start`, { method: "POST" }),
  recordingStatus: (slug: string, identity: string) => request<{ recording: null | { id: string; status: string; hostName: string; consents: Array<{ displayName: string; identity: string; decision: string }>; myDecision: string; startedAt: string | null; endedAt: string | null; uploadProgressPercent: number; lastError: string; canRetry: boolean }; meetingStatus: string }>(`/meetings/${encodeURIComponent(slug)}/recording/status?identity=${encodeURIComponent(identity)}`),
  recordingConsent: (slug: string, recordingId: string, identity: string, accepted: boolean) => request<{ success: boolean; status: string }>(`/meetings/${encodeURIComponent(slug)}/recording/consent`, { method: "POST", body: JSON.stringify({ recordingId, identity, accepted }) }),
  stopRecording: (slug: string) => request<{ success: boolean; status: string }>(`/meetings/${encodeURIComponent(slug)}/recording/stop`, { method: "POST" }),
  retryRecording: (slug: string) => request<{ success: boolean; status: string }>(`/meetings/${encodeURIComponent(slug)}/recording/retry`, { method: "POST" }),
  myRecordings: () => request<{ recordings: Array<{ id: string; meetingSlug: string; meetingTitle: string; hostName: string; participants: Array<{ displayName: string; isGuest: boolean }>; startedAt: string | null; endedAt: string | null; durationSeconds: number; fileSize: number; status: string }> }>("/recordings/mine"),
  recordingPlayback: (id: string, inviteSlug?: string) => request<{ playbackUrl: string; expiresInSeconds: number }>(`/recordings/${encodeURIComponent(id)}/playback${inviteSlug ? `?invite=${encodeURIComponent(inviteSlug)}` : ""}`),
  publicPrayerRecordings: () => request<{ recordings: Array<{ id: string; meetingSlug: string; meetingTitle: string; hostName: string; participants: Array<{ displayName: string; isGuest: boolean }>; startedAt: string | null; endedAt: string | null; expiresAt: string; durationSeconds: number; fileSize: number; status: string; meetingType: "prayer"; public: true }> }>("/recordings/public-prayers"),
  meetingRecording: (slug: string) => request<{ pending?: boolean; status?: string; recording?: { id: string; meetingTitle: string; meetingType: "meeting" | "prayer"; hostName: string; startedAt: string | null; endedAt: string | null; durationSeconds: number }; playbackUrl?: string; expiresAt?: string }>(`/meetings/${encodeURIComponent(slug)}/recording`),
  pageView: (path: string, pageLoad = false) => request<{ accepted: boolean }>("/analytics/page-view", { method: "POST", body: JSON.stringify({ path, pageLoad }) }),
  adminOverview: () => request<any>("/admin/overview"),
  adminMeetings: (page = 1, q = "", status = "", sort = "newest") => request<any>(`/admin/meetings?page=${page}&limit=20&sort=${sort}${q ? `&q=${encodeURIComponent(q)}` : ""}${status ? `&status=${encodeURIComponent(status)}` : ""}`),
  adminAttendance: (slug: string, page = 1) => request<any>(`/admin/meetings/${encodeURIComponent(slug)}/attendance?page=${page}&limit=20`),
  adminTerminateMeeting: (slug: string) => request<{ success: boolean }>(`/admin/meetings/${encodeURIComponent(slug)}/terminate`, { method: "POST" }),
  adminUsers: (q = "", page = 1, sort = "newest", status = "") => request<any>(`/admin/users?page=${page}&limit=20&sort=${sort}${q ? `&q=${encodeURIComponent(q)}` : ""}${status ? `&status=${encodeURIComponent(status)}` : ""}`),
  adminSetUserStatus: (id: string, status: "active" | "suspended") => request<{ success: boolean; user: { id: string; accountStatus: "active" | "suspended" } }>(`/admin/users/${encodeURIComponent(id)}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
  adminSetMeetingPermission: (id: string, allowed: boolean) => request<{ success: boolean; user: { id: string; canCreateMeetings: boolean } }>(`/admin/users/${encodeURIComponent(id)}/meeting-permission`, { method: "PATCH", body: JSON.stringify({ allowed }) }),
  adminRecordings: (page = 1, q = "", status = "", sort = "newest") => request<any>(`/admin/recordings?page=${page}&limit=20&sort=${sort}${q ? `&q=${encodeURIComponent(q)}` : ""}${status ? `&status=${encodeURIComponent(status)}` : ""}`),
  adminActivity: (page = 1, q = "", category = "", sort = "newest") => request<any>(`/admin/activity?page=${page}&limit=20&sort=${sort}${q ? `&q=${encodeURIComponent(q)}` : ""}${category ? `&category=${encodeURIComponent(category)}` : ""}`),
  adminDeleteMeeting: (slug: string) => request<{ success: boolean }>(`/admin/meetings/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  adminDeleteUser: (id: string) => request<{ success: boolean }>(`/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" }),
  adminDeleteRecording: (id: string) => request<{ success: boolean }>(`/admin/recordings/${encodeURIComponent(id)}`, { method: "DELETE" }),
  sendPrivateMessage: (slug: string, recipientUserId: string, message: string) =>
    request<{ message: PrivateMessage }>(`/meetings/${encodeURIComponent(slug)}/private-messages`, {
      method: "POST", body: JSON.stringify({ recipientUserId, message }),
    }),
};

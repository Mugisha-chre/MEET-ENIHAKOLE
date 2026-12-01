/** One page-wide native media engine shared by feed, picker and trimmer. */
export type IjamboAudioStatus = { playing: boolean; blocked: boolean; currentTime: number; url: string };
type PlayOptions = { loop?: boolean; muted?: boolean };

class IjamboAudioEngine {
  private audio: HTMLAudioElement | null = null;
  private activeUrl = "";
  private startAt = 0;
  private endAt = 0;
  private looping = true;
  private generation = 0;
  private raf = 0;
  private muted = false;
  private status: IjamboAudioStatus = { playing: false, blocked: false, currentTime: 0, url: "" };
  private listeners = new Set<(state: IjamboAudioStatus) => void>();
  private prefetchController: AbortController | null = null;
  private prefetched = new Map<string, ArrayBuffer>();

  private getElement() {
    if (typeof window === "undefined") return null;
    if (!this.audio) {
      const element = new Audio();
      element.preload = "metadata";
      element.crossOrigin = "anonymous";
      element.setAttribute("playsinline", "true");
      element.addEventListener("play", () => this.emit({ playing: true, blocked: false }));
      element.addEventListener("pause", () => this.emit({ playing: false }));
      element.addEventListener("timeupdate", () => this.emit({ currentTime: element.currentTime }));
      element.addEventListener("error", () => this.emit({ playing: false, blocked: true }));
      this.audio = element;
    }
    return this.audio;
  }

  private emit(patch: Partial<IjamboAudioStatus>) {
    this.status = { ...this.status, ...patch, url: this.activeUrl };
    this.listeners.forEach((listener) => listener(this.status));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("ijambo-audio-state", { detail: this.status }));
  }

  subscribe(listener: (state: IjamboAudioStatus) => void) {
    this.listeners.add(listener);
    listener(this.status);
    return () => { this.listeners.delete(listener); };
  }

  async unlock() {
    const element = this.getElement();
    if (!element) return false;
    try {
      const wasMuted = element.muted;
      element.muted = true;
      await element.play();
      element.pause();
      element.muted = this.muted || wasMuted;
      this.emit({ blocked: false });
      return true;
    } catch {
      element.muted = this.muted;
      return false;
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    const element = this.getElement();
    if (element) element.muted = muted;
  }
  getMuted() { return this.muted; }

  private waitForMetadata(element: HTMLAudioElement, generation: number) {
    if (element.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(element.duration)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => { element.removeEventListener("loadedmetadata", onReady); element.removeEventListener("error", onError); };
      const onReady = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error("This music track could not be loaded.")); };
      element.addEventListener("loadedmetadata", onReady, { once: true });
      element.addEventListener("error", onError, { once: true });
      if (generation !== this.generation) { cleanup(); reject(new Error("Playback was replaced.")); }
    });
  }

  async play(url: string, start = 0, end = 0, options: PlayOptions = {}) {
    const element = this.getElement();
    if (!element || !url) return false;
    const generation = ++this.generation;
    this.stopLoopMonitor();
    element.pause();
    this.activeUrl = url;
    this.looping = options.loop !== false;
    this.muted = options.muted ?? this.muted;
    element.muted = this.muted;
    if (element.src !== url) { element.src = url; element.load(); }
    this.emit({ playing: false, blocked: false, currentTime: 0, url });
    try {
      await this.waitForMetadata(element, generation);
      if (generation !== this.generation) return false;
      const duration = Number.isFinite(element.duration) ? element.duration : 0;
      this.startAt = Math.max(0, Math.min(Math.max(0, duration - 0.08), Number(start) || 0));
      this.endAt = Math.max(this.startAt + 0.08, Math.min(duration || Number(end) || 0, Number(end) > this.startAt ? Number(end) : duration));
      if (Math.abs(element.currentTime - this.startAt) > 0.04) {
        element.currentTime = this.startAt;
        if (element.seeking) await new Promise<void>((resolve) => element.addEventListener("seeked", () => resolve(), { once: true }));
      }
      if (generation !== this.generation) return false;
      await element.play();
      this.emit({ playing: true, blocked: false, currentTime: element.currentTime });
      this.monitor(generation);
      return true;
    } catch {
      if (generation === this.generation) this.emit({ playing: false, blocked: true });
      return false;
    }
  }

  private monitor(generation: number) {
    const step = () => {
      const element = this.audio;
      if (!element || generation !== this.generation || element.paused) { this.raf = 0; return; }
      if (this.looping && this.endAt > this.startAt && element.currentTime >= this.endAt - 0.045) {
        const previousVolume = element.volume;
        try { element.volume = Math.min(previousVolume, 0.18); } catch { /* iOS may lock element volume. */ }
        element.currentTime = this.startAt;
        element.addEventListener("seeked", () => { try { element.volume = previousVolume; } catch { /* iOS may lock element volume. */ } }, { once: true });
      }
      this.emit({ currentTime: element.currentTime });
      this.raf = requestAnimationFrame(step);
    };
    if (!this.raf) this.raf = requestAnimationFrame(step);
  }

  private stopLoopMonitor() { if (this.raf && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.raf); this.raf = 0; }
  pause() { this.generation += 1; this.stopLoopMonitor(); this.audio?.pause(); this.emit({ playing: false }); }
  stop(release = false) {
    this.pause();
    if (release && this.audio) { this.audio.removeAttribute("src"); this.audio.load(); this.activeUrl = ""; this.emit({ url: "", currentTime: 0 }); }
  }

  async prefetch(url: string) {
    if (!url || typeof fetch !== "function") return;
    this.prefetchController?.abort();
    const controller = new AbortController(); this.prefetchController = controller;
    try {
      const response = await fetch(url, { headers: { Range: "bytes=0-65535" }, mode: "cors", credentials: "omit", signal: controller.signal });
      if (!response.ok && response.status !== 206) return;
      if (response.status === 206) {
        this.prefetched.set(url, await response.arrayBuffer());
        while (this.prefetched.size > 2) this.prefetched.delete(this.prefetched.keys().next().value as string);
      } else if (response.body) await response.body.cancel();
    } catch { /* Opportunistic only; never blocks a post or playback. */ }
  }
  dispose() { this.prefetchController?.abort(); this.stop(true); this.audio = null; this.prefetched.clear(); }
}

export const ijamboAudioEngine = new IjamboAudioEngine();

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
  private loopTransition = false;
  private guardTimer = 0;
  private muted = false;
  private status: IjamboAudioStatus = { playing: false, blocked: false, currentTime: 0, url: "" };
  private listeners = new Set<(state: IjamboAudioStatus) => void>();
  private prefetchController: AbortController | null = null;

  private getElement() {
    if (typeof window === "undefined") return null;
    if (!this.audio) {
      const element = new Audio();
      element.preload = "auto";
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
    let silentUrl = "";
    const source = element.getAttribute("src") || "";
    try {
      const previousMuted = element.muted;
      const previousTime = element.currentTime;
      element.muted = true;
      // A real, valid silent WAV lets browsers unlock this persistent media element
      // from the current user gesture, even before a track has been selected.
      if (!source) {
        const sampleRate = 8_000; const sampleCount = 800;
        const wav = new ArrayBuffer(44 + sampleCount * 2); const view = new DataView(wav);
        const write = (offset: number, value: string) => { for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index)); };
        write(0, "RIFF"); view.setUint32(4, 36 + sampleCount * 2, true); write(8, "WAVE"); write(12, "fmt ");
        view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, "data"); view.setUint32(40, sampleCount * 2, true);
        silentUrl = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
        element.src = silentUrl; element.load();
      }
      const playback = element.play();
      if (playback) await playback;
      element.pause();
      if (!source) { element.removeAttribute("src"); element.load(); URL.revokeObjectURL(silentUrl); }
      else { try { element.currentTime = previousTime; } catch { /* Metadata may still be loading. */ } }
      element.muted = this.muted || previousMuted;
      this.emit({ blocked: false, playing: false });
      return true;
    } catch {
      if (silentUrl) {
        element.pause(); element.removeAttribute("src"); element.load(); URL.revokeObjectURL(silentUrl);
      }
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
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timeout);
        element.removeEventListener("loadedmetadata", onReady);
        element.removeEventListener("error", onError);
        element.removeEventListener("emptied", onReplaced);
      };
      const finish = (error?: Error) => { if (settled) return; settled = true; cleanup(); error ? reject(error) : resolve(); };
      const onReady = () => generation === this.generation ? finish() : finish(new Error("Playback was replaced."));
      const onError = () => finish(new Error("This music track could not be loaded."));
      const onReplaced = () => { if (generation !== this.generation) finish(new Error("Playback was replaced.")); };
      const timeout = window.setTimeout(() => finish(new Error("This music track took too long to load.")), 15_000);
      element.addEventListener("loadedmetadata", onReady);
      element.addEventListener("error", onError);
      element.addEventListener("emptied", onReplaced);
      if (generation !== this.generation) finish(new Error("Playback was replaced."));
    });
  }

  /** Starts buffering a track (and parks it on its clip start) before anything asks to play it, so playback begins instantly. */
  warm(url: string, start = 0) {
    const element = this.getElement();
    if (!element || !url || !element.paused) return;
    if (element.src !== url) { element.src = url; element.load(); }
    const seek = () => { try { if (start > 0 && Math.abs(element.currentTime - start) > 0.1) element.currentTime = Math.min(start, Math.max(0, (element.duration || start + 1) - 0.1)); } catch { /* metadata not ready */ } };
    if (element.readyState >= HTMLMediaElement.HAVE_METADATA) seek(); else element.addEventListener("loadedmetadata", seek, { once: true });
  }

  /** Resolves true once the given track can play without stalling, or false after `timeoutMs` (never rejects). */
  whenReady(url: string, timeoutMs = 2000) {
    const element = this.getElement();
    if (!element || !url) return Promise.resolve(false);
    if (element.src === url && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !element.seeking) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const done = (value: boolean) => { window.clearTimeout(timer); element.removeEventListener("canplay", onReady); element.removeEventListener("error", onFail); resolve(value); };
      const onReady = () => { if (element.src === url && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && !element.seeking) done(true); };
      const onFail = () => done(false);
      const timer = window.setTimeout(() => done(false), timeoutMs);
      element.addEventListener("canplay", onReady); element.addEventListener("error", onFail);
    });
  }

  async play(url: string, start = 0, end = 0, options: PlayOptions = {}) {
    const element = this.getElement();
    if (!element || !url) return false;
    const generation = ++this.generation;
    this.stopLoopMonitor();
    this.stopGuard();
    this.loopTransition = false;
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
      this.startGuard(generation);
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
      if (this.endAt > this.startAt && !this.loopTransition && element.currentTime >= this.endAt - 0.055) {
        if (this.looping) { this.transitionLoop(generation); return; }
        this.pause(); return;
      }
      this.emit({ currentTime: element.currentTime });
      this.raf = requestAnimationFrame(step);
    };
    if (!this.raf) this.raf = requestAnimationFrame(step);
  }

  /** Independent watchdog: even if animation frames are throttled or a loop hand-over was interrupted, playback can never run past the clip end. */
  private startGuard(generation: number) {
    this.stopGuard();
    if (typeof window === "undefined") return;
    this.guardTimer = window.setInterval(() => {
      const element = this.audio;
      if (!element || generation !== this.generation) { this.stopGuard(); return; }
      if (element.paused || this.loopTransition || this.endAt <= this.startAt) return;
      const time = element.currentTime;
      const outside = time >= this.endAt - 0.02 || time < this.startAt - 0.5;
      if (!outside) {
        // The frame-based monitor stopped (it must always be running while playing): restart it.
        if (!this.raf) this.monitor(generation);
        return;
      }
      if (this.looping) this.transitionLoop(generation);
      else this.pause();
    }, 70);
  }
  private stopGuard() { if (this.guardTimer && typeof window !== "undefined") window.clearInterval(this.guardTimer); this.guardTimer = 0; }

  private transitionLoop(generation: number) {
    const element = this.audio;
    if (!element || generation !== this.generation || this.loopTransition) return;
    this.loopTransition = true;
    this.stopLoopMonitor();
    const originalVolume = element.volume;
    const fadeMs = 35;
    let fadeStarted = 0;
    const fadeOut = (now: number) => {
      if (!this.audio || generation !== this.generation || element.paused) { this.loopTransition = false; return; }
      if (!fadeStarted) fadeStarted = now;
      const progress = Math.min(1, (now - fadeStarted) / fadeMs);
      try { element.volume = originalVolume * (1 - progress); } catch { /* Some mobile browsers lock media-element volume. */ }
      if (progress < 1) { this.raf = requestAnimationFrame(fadeOut); return; }
      let fadeInStarted = false;
      let fadeInFinished = false;
      const beginFadeIn = () => {
        if (fadeInStarted || fadeInFinished) return;
        fadeInStarted = true; fadeStarted = 0;
        this.raf = requestAnimationFrame(fadeIn);
      };
      const fadeIn = (time: number) => {
        if (fadeInFinished || generation !== this.generation) return;
        if (!fadeStarted) fadeStarted = time;
        const inProgress = Math.min(1, (time - fadeStarted) / fadeMs);
        try { element.volume = originalVolume * inProgress; } catch { /* Some mobile browsers lock media-element volume. */ }
        if (inProgress < 1) { this.raf = requestAnimationFrame(fadeIn); return; }
        fadeInFinished = true;
        this.loopTransition = false;
        this.raf = 0; // the id held here belongs to this finished callback; without clearing it the loop monitor would never restart (clip played only twice)
        try { element.volume = originalVolume; } catch { /* ignore */ }
        this.emit({ currentTime: element.currentTime });
        this.monitor(generation);
      };
      const onSeeked = () => beginFadeIn();
      element.addEventListener("seeked", onSeeked, { once: true });
      try { element.currentTime = this.startAt; } catch { element.removeEventListener("seeked", onSeeked); this.loopTransition = false; this.raf = 0; try { element.volume = originalVolume; } catch { /* ignore */ } this.monitor(generation); return; }
      if (!element.seeking && Math.abs(element.currentTime - this.startAt) < 0.08) {
        element.removeEventListener("seeked", onSeeked);
        beginFadeIn();
      }
    };
    this.raf = requestAnimationFrame(fadeOut);
  }

  private stopLoopMonitor() { if (this.raf && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.raf); this.raf = 0; }
  pause() { this.generation += 1; this.loopTransition = false; this.stopLoopMonitor(); this.stopGuard(); this.audio?.pause(); if (this.audio) { try { this.audio.volume = 1; } catch { /* ignore */ } } this.emit({ playing: false }); }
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
        // Consume only the first 64 KB so the browser's HTTP cache may reuse the range.
        await response.arrayBuffer();
      } else if (response.body) await response.body.cancel();
    } catch { /* Opportunistic only; never blocks a post or playback. */ }
  }
  dispose() { this.prefetchController?.abort(); this.stop(true); this.audio = null; }
}

export const ijamboAudioEngine = new IjamboAudioEngine();

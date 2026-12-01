import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SAMPLE_RATE = 2_000;
const MAX_PCM_BYTES = 16 * 1024 * 1024;

/**
 * Read the real media duration from the uploaded source. Cloudinary's asset
 * response can omit duration for some audio encodings, so uploads use this
 * verified media probe as a fallback instead of rejecting otherwise valid files.
 */
export async function probeAudioDurationSeconds(source: Buffer | string): Promise<number> {
  const fromUrl = typeof source === "string";
  if (fromUrl && !/^https:\/\/res\.cloudinary\.com\//i.test(source)) {
    throw new Error("Audio source must be a Cloudinary HTTPS URL.");
  }
  if (!source.length) throw new Error("Audio source is empty.");

  const configuredProbe = process.env.FFPROBE_PATH?.trim();
  const configuredFfmpeg = process.env.FFMPEG_PATH?.trim();
  const siblingProbe = configuredFfmpeg && (configuredFfmpeg.includes("/") || configuredFfmpeg.includes("\\"))
    ? path.join(path.dirname(configuredFfmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe")
    : "ffprobe";
  const executable = configuredProbe || siblingProbe;
  let temporaryDirectory = "";
  let input = "";

  try {
    if (fromUrl) input = source;
    else {
      // FFprobe cannot reliably report duration for VBR audio read from stdin;
      // a short-lived local file lets it inspect container headers and indexes.
      temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "ijambo-audio-probe-"));
      input = path.join(temporaryDirectory, "source.audio");
      await writeFile(input, source);
    }

    return await new Promise<number>((resolve, reject) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(executable, [
          "-v", "error", "-show_entries", "format=duration",
          "-of", "default=noprint_wrappers=1:nokey=1", input,
        ], { stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        reject(error);
        return;
      }

      let output = "";
      let stderr = "";
      let settled = false;
      const timer = setTimeout(() => child.kill("SIGKILL"), fromUrl ? 60_000 : 30_000);
      timer.unref?.();
      const finish = (error?: Error, duration?: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else if (duration === undefined || !Number.isFinite(duration) || duration <= 0) reject(new Error("The audio duration could not be read."));
        else resolve(duration);
      };

      const stdout = child.stdout;
      const stderrStream = child.stderr;
      if (!stdout || !stderrStream) {
        child.kill("SIGKILL");
        finish(new Error("FFprobe streams could not be initialized."));
        return;
      }
      stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (output.length > 4096) {
          child.kill("SIGKILL");
          finish(new Error("FFprobe returned an invalid duration response."));
        }
      });
      stderrStream.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString("utf8"); });
      child.once("error", (error) => finish(new Error(`FFprobe could not start: ${error.message}`)));
      child.once("close", (code) => {
        if (settled) return;
        if (code !== 0) return finish(new Error(stderr.trim() || `Audio duration probing failed (ffprobe exit ${code}).`));
        const duration = Number.parseFloat(output.trim().split(/\s+/)[0] || "");
        finish(undefined, duration);
      });
    });
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Decode a compressed source on the server and keep only a compact peak envelope.
 * The client never has to download/decode a full track to draw its trim waveform.
 */
export function createAudioWaveformPeaks(source: Buffer | string, durationSeconds: number): Promise<number[]> {
  const fromUrl = typeof source === "string";
  if (fromUrl && !/^https:\/\/res\.cloudinary\.com\//i.test(source)) return Promise.reject(new Error("Audio source must be a Cloudinary HTTPS URL."));
  if (!source.length || !Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 3600) {
    return Promise.reject(new Error("Audio duration must be between 1 second and 60 minutes."));
  }

  const peakCount = Math.max(16, Math.min(600, Math.ceil(durationSeconds * 12)));
  const expectedSamples = Math.max(1, Math.ceil(durationSeconds * SAMPLE_RATE));
  const samplesPerPeak = Math.max(1, Math.ceil(expectedSamples / peakCount));
  const executable = process.env.FFMPEG_PATH?.trim() || "ffmpeg";

  return new Promise<number[]>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(executable, [
        "-hide_banner", "-loglevel", "error", "-i", fromUrl ? source : "pipe:0", "-vn",
        "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1",
      ], { stdio: [fromUrl ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }

    const peaks: number[] = [];
    let currentPeak = 0;
    let samplesInPeak = 0;
    let decodedBytes = 0;
    let carry: Buffer = Buffer.alloc(0);
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), fromUrl ? 300_000 : 60_000);
    timer.unref?.();

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else {
        if (samplesInPeak > 0 && peaks.length < peakCount) peaks.push(Math.round(currentPeak * 1000) / 1000);
        while (peaks.length < 16) peaks.push(peaks.at(-1) || 0);
        resolve(peaks.slice(0, 600));
      }
    };

    const stdout = child.stdout;
    const stderrStream = child.stderr;
    const stdin = child.stdin;
    if (!stdout || !stderrStream || (!fromUrl && !stdin)) {
      child.kill("SIGKILL");
      finish(new Error("FFmpeg streams could not be initialized."));
      return;
    }

    stdout.on("data", (chunk: Buffer) => {
      decodedBytes += chunk.length;
      if (decodedBytes > MAX_PCM_BYTES) {
        child.kill("SIGKILL");
        finish(new Error("Decoded audio exceeds the waveform processing limit."));
        return;
      }
      const input = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const usableLength = input.length - (input.length % 2);
      carry = usableLength < input.length ? input.subarray(usableLength) : Buffer.alloc(0);
      for (let offset = 0; offset < usableLength && peaks.length < peakCount; offset += 2) {
        currentPeak = Math.max(currentPeak, Math.abs(input.readInt16LE(offset)) / 32768);
        samplesInPeak += 1;
        if (samplesInPeak >= samplesPerPeak) {
          peaks.push(Math.round(currentPeak * 1000) / 1000);
          currentPeak = 0;
          samplesInPeak = 0;
        }
      }
    });
    stderrStream.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString("utf8"); });
    child.once("error", (error) => finish(new Error(`FFmpeg could not start: ${error.message}`)));
    child.once("close", (code) => {
      if (settled) return;
      if (code !== 0) return finish(new Error(stderr.trim() || `Audio decoding failed (ffmpeg exit ${code}).`));
      if (peaks.length < 16) return finish(new Error("Could not extract a usable waveform from this audio file."));
      finish();
    });
    if (stdin && !fromUrl) {
      stdin.once("error", (error) => finish(new Error(`Audio could not be decoded: ${error.message}`)));
      stdin.end(source);
    }
  });
}

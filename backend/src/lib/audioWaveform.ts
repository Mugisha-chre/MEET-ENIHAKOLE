import { spawn } from "node:child_process";

const SAMPLE_RATE = 2_000;
const MAX_PCM_BYTES = 16 * 1024 * 1024;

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

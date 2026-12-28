import { AudioKitError } from "./errors";
import { type LevelMeter, createLevelMeter } from "./level-meter";
import { createListeners } from "./listeners";
import { getExtension } from "./mime";
import type { FinishReason, Recording, RecordingStatus } from "./types";
import { mergeWavChunks } from "./wav-chunks";

const TICK_MS = 50;
const TIMESLICE_MS = 1000;
const STOP_TIMEOUT_MS = 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;

type Timer = ReturnType<typeof setTimeout>;

interface Waiter {
  resolve(file: File | null): void;
  reject(error: AudioKitError): void;
}

export interface RecordingConfig {
  id: string;
  stream: MediaStream;
  mimeType: string | undefined;
  bitsPerSecond: number | undefined;
  maxDuration: number | undefined;
  maxSize: number | undefined;
  minDuration: number;
  pauseWhenHidden: boolean;
  onFinish(notifyRecording: () => void): void;
}

export const createRecording = ({
  id,
  stream,
  mimeType,
  bitsPerSecond,
  maxDuration,
  maxSize,
  minDuration,
  pauseWhenHidden,
  onFinish,
}: RecordingConfig): Recording => {
  const mediaRecorder = new MediaRecorder(stream, {
    mimeType: mimeType || undefined,
    audioBitsPerSecond: bitsPerSecond,
  });
  if (maxSize === undefined) mediaRecorder.start();
  else mediaRecorder.start(TIMESLICE_MS);
  const startedMimeType = mediaRecorder.mimeType || mimeType;

  let status: RecordingStatus = "recording";
  let finishReason: FinishReason | null = null;
  let file: File | null = null;
  let duration = 0;
  let level = 0;
  let muted = false;

  let chunks: Blob[] = [];
  let size = 0;
  let elapsedMs = 0;
  let runningSince: number | null = null;
  let autoPaused = false;
  let failure: AudioKitError | null = null;
  let failureCause: unknown;
  let waiters: Waiter[] = [];

  let ticker: Timer | undefined;
  let limitTimer: Timer | undefined;
  let stopTimer: Timer | undefined;
  let meter: LevelMeter | null | undefined;

  const isRunning = (): boolean => status === "recording" || status === "paused";
  const isFinished = (): boolean => !isRunning() && status !== "finishing";

  const elapsed = (): number =>
    runningSince === null ? elapsedMs : elapsedMs + performance.now() - runningSince;

  const requestMeter = (): void => {
    if (meter === undefined && isRunning()) meter = createLevelMeter(stream);
  };

  const tick = (): void => {
    duration = elapsed() / 1000;
    level = meter?.read() ?? 0;
    listeners.notify();
  };

  const watchMaxDuration = (): void => {
    if (maxDuration === undefined) return;
    const remaining = maxDuration * 1000 - elapsed();
    if (remaining <= 0) finish("max-duration");
    else limitTimer = setTimeout(watchMaxDuration, Math.min(Math.ceil(remaining), MAX_TIMER_MS));
  };

  const startClock = (): void => {
    runningSince = performance.now();
    ticker = setInterval(tick, TICK_MS);
    watchMaxDuration();
  };

  const stopClock = (): void => {
    elapsedMs = elapsed();
    runningSince = null;
    duration = elapsedMs / 1000;
    level = 0;
    clearInterval(ticker);
    clearTimeout(limitTimer);
  };

  const stopMediaRecorder = (): boolean => {
    if (mediaRecorder.state === "inactive") return false;
    try {
      mediaRecorder.stop();
      return true;
    } catch {
      return false;
    }
  };

  const limitStopWait = (): void => {
    stopTimer ??= setTimeout(complete, STOP_TIMEOUT_MS);
  };

  const finish = (reason: FinishReason): void => {
    if (!isRunning()) return;
    stopClock();
    status = "finishing";
    finishReason = reason;
    if (!stopMediaRecorder()) limitStopWait();
    listeners.notify();
  };

  const interrupt = (): void => {
    limitStopWait();
    finish("interrupted");
  };

  const release = (): void => {
    stopClock();
    clearTimeout(stopTimer);
    document.removeEventListener("visibilitychange", followVisibility);
    mediaRecorder.removeEventListener("dataavailable", collect);
    mediaRecorder.removeEventListener("error", handleError);
    mediaRecorder.removeEventListener("stop", complete);
    stopMediaRecorder();
    for (const track of stream.getTracks()) {
      track.removeEventListener("ended", interrupt);
      track.stop();
    }
    meter?.close();
    meter = null;
    chunks = [];
  };

  const end = (finalStatus: "completed" | "cancelled" | "failed"): void => {
    status = finalStatus;
    const settled = waiters;
    waiters = [];
    onFinish(() => {
      listeners.notify();
      listeners.clear();
    });
    for (const waiter of settled) {
      if (failure) waiter.reject(failure);
      else waiter.resolve(file);
    }
  };

  const save = (parts: BlobPart[], type: string): void => {
    file = new File(parts, `${id}.${getExtension(type)}`, { type });
    end("completed");
  };

  const saveMerged = async (data: Blob[], type: string): Promise<void> => {
    const parts = await mergeWavChunks(data).catch(() => data);
    if (status === "finishing") save(parts, type);
  };

  const complete = (): void => {
    const wasRunning = isRunning();
    if (wasRunning) finishReason = "interrupted";
    const data = chunks;
    release();
    if (duration < minDuration) {
      end("cancelled");
      return;
    }
    if (size === 0) {
      failure = new AudioKitError("RECORDING_FAILED", "The recording has no audio data", {
        cause: failureCause,
      });
      end("failed");
      return;
    }
    const type = startedMimeType || data[0]?.type || "";
    if (getExtension(type) !== "wav" || data.length === 1) {
      save(data, type);
      return;
    }
    status = "finishing";
    if (wasRunning) listeners.notify();
    void saveMerged(data, type);
  };

  const collect = ({ data }: BlobEvent): void => {
    if (data.size === 0) return;
    chunks.push(data);
    size += data.size;
    if (maxSize !== undefined && size >= maxSize) finish("max-size");
  };

  const handleError = (event: Event): void => {
    failureCause = (event as ErrorEvent).error;
    interrupt();
  };

  const suspend = (): void => {
    mediaRecorder.pause();
    stopClock();
    status = "paused";
    listeners.notify();
  };

  const proceed = (): void => {
    autoPaused = false;
    if (status !== "paused" || mediaRecorder.state === "inactive") return;
    mediaRecorder.resume();
    status = "recording";
    startClock();
    listeners.notify();
  };

  const followVisibility = (): void => {
    if (document.visibilityState !== "hidden") {
      if (autoPaused) proceed();
    } else if (status === "recording" && mediaRecorder.state !== "inactive") {
      autoPaused = true;
      suspend();
    }
  };

  const setMuted = (value: boolean): void => {
    if (!isRunning() || muted === value) return;
    muted = value;
    for (const track of stream.getAudioTracks()) track.enabled = !value;
    listeners.notify();
  };

  const afterFinish = (): Promise<File | null> => {
    if (failure) return Promise.reject(failure);
    if (isFinished()) return Promise.resolve(file);
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  };

  const recording: Recording = {
    id,
    get status() {
      return status;
    },
    get duration() {
      return duration;
    },
    get muted() {
      return muted;
    },
    get level() {
      requestMeter();
      return level;
    },
    get completed() {
      return file !== null;
    },
    get file() {
      return file;
    },
    get finishReason() {
      return finishReason;
    },
    pause: () => {
      autoPaused = false;
      if (status === "recording" && mediaRecorder.state !== "inactive") suspend();
    },
    resume: proceed,
    mute: () => setMuted(true),
    unmute: () => setMuted(false),
    stop: () => {
      finish("stopped");
      const result = afterFinish();
      result.catch(() => {});
      return result;
    },
    cancel: () => {
      if (isFinished()) return;
      finishReason = null;
      release();
      end("cancelled");
    },
    afterFinish,
    subscribe: (listener) => {
      requestMeter();
      const unsubscribe = listeners.add(listener);
      if (isFinished()) unsubscribe();
      return unsubscribe;
    },
  };

  const listeners = createListeners(() => recording);

  mediaRecorder.addEventListener("dataavailable", collect);
  mediaRecorder.addEventListener("error", handleError);
  mediaRecorder.addEventListener("stop", complete);
  for (const track of stream.getTracks()) track.addEventListener("ended", interrupt);
  startClock();
  if (pauseWhenHidden) {
    document.addEventListener("visibilitychange", followVisibility);
    followVisibility();
  }

  return recording;
};

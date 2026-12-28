import { AudioKitError, type AudioKitErrorCode } from "./errors";
import { createListeners } from "./listeners";
import { selectMimeType } from "./mime";
import { createRecording } from "./recording";
import type { AudioRecorder, AudioRecorderOptions, Recording, StartOptions } from "./types";

interface Attempt {
  promise: Promise<Recording>;
  abort(): void;
}

const MICROPHONE_ERRORS = new Map<unknown, [AudioKitErrorCode, string]>([
  ["NotAllowedError", ["PERMISSION_DENIED", "Microphone access was denied"]],
  ["SecurityError", ["PERMISSION_DENIED", "Microphone access was denied"]],
  ["NotFoundError", ["MICROPHONE_NOT_FOUND", "No suitable microphone was found"]],
  ["OverconstrainedError", ["MICROPHONE_NOT_FOUND", "No suitable microphone was found"]],
]);

const assertOptions = (options: AudioRecorderOptions): void => {
  for (const name of ["maxDuration", "maxSize", "bitsPerSecond"] as const) {
    const value = options[name];
    if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
      throw new AudioKitError("INVALID_OPTION", `"${name}" must be a positive finite number`);
    }
  }
  const { minDuration } = options;
  if (minDuration !== undefined && !(Number.isFinite(minDuration) && minDuration >= 0)) {
    throw new AudioKitError("INVALID_OPTION", '"minDuration" must be a finite number from 0');
  }
};

const requestMicrophone = async (
  constraints: MediaTrackConstraints | undefined,
): Promise<MediaStream> => {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: constraints ?? true });
  } catch (cause) {
    const [code, message] = MICROPHONE_ERRORS.get((cause as Error | undefined)?.name) ?? [
      "MICROPHONE_UNAVAILABLE",
      "The microphone could not be opened",
    ];
    throw new AudioKitError(code, message, { cause });
  }
};

const stopTracks = (stream: MediaStream): void => {
  for (const track of stream.getTracks()) track.stop();
};

/** Whether this browser can record the microphone. */
export const isRecordingSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.mediaDevices?.getUserMedia === "function" &&
  typeof MediaRecorder !== "undefined";

/** Creates a microphone recorder. Throws `INVALID_OPTION` for wrong limits. */
export const createAudioRecorder = (options: AudioRecorderOptions = {}): AudioRecorder => {
  assertOptions(options);
  const defaults = { ...options };
  let active: Recording | null = null;
  let attempt: Attempt | null = null;
  const listeners = createListeners(() => active);

  const open = async (options: StartOptions, isCurrent: () => boolean): Promise<Recording> => {
    if (active) {
      throw new AudioKitError(
        "INVALID_STATE",
        "Stop the active recording before starting a new one",
      );
    }
    assertOptions(options);
    if (!isRecordingSupported()) {
      throw new AudioKitError("UNSUPPORTED", "This browser cannot record audio");
    }
    const id = options.id ?? crypto.randomUUID();
    const maxDuration = options.maxDuration ?? defaults.maxDuration;
    const maxSize = options.maxSize ?? defaults.maxSize;
    const stream = await requestMicrophone(defaults.constraints);
    if (!isCurrent()) {
      stopTracks(stream);
      throw new AudioKitError("ABORTED", "The start was cancelled");
    }
    try {
      active = createRecording({
        id,
        stream,
        mimeType: selectMimeType(defaults.mimeType),
        bitsPerSecond: defaults.bitsPerSecond,
        maxDuration,
        maxSize,
        minDuration: defaults.minDuration ?? 0,
        pauseWhenHidden: defaults.pauseWhenHidden ?? true,
        onFinish: (notifyRecording) => {
          active = null;
          notifyRecording();
          listeners.notify();
        },
      });
    } catch (cause) {
      stopTracks(stream);
      throw new AudioKitError("RECORDING_FAILED", "The recording could not be started", { cause });
    }
    const recording = active;
    attempt = null;
    listeners.notify();
    return recording;
  };

  const start = (options: StartOptions = {}): Promise<Recording> => {
    if (attempt) return attempt.promise;
    let abort = (): void => {};
    const promise = new Promise<Recording>((resolve, reject) => {
      abort = () => {
        attempt = null;
        reject(new AudioKitError("ABORTED", "The start was cancelled"));
      };
      open(options, () => attempt === current).then(resolve, (error) => {
        if (attempt === current) attempt = null;
        reject(error);
      });
    });
    const current: Attempt = { promise, abort };
    attempt = current;
    return promise;
  };

  return {
    get recording() {
      return active;
    },
    start,
    stop: () => {
      if (active) return active.stop();
      attempt?.abort();
      return Promise.resolve(null);
    },
    subscribe: listeners.add,
  };
};

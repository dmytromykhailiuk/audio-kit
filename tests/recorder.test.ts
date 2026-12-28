import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioKitError, type AudioKitErrorCode } from "../src/errors";
import { createAudioRecorder, isRecordingSupported } from "../src/recorder";
import type { AudioRecorder, Recording } from "../src/types";
import {
  type RecordingFakes,
  collectUnhandledRejections,
  installRecordingFakes,
  settle,
} from "./helpers/recording";

let fakes: RecordingFakes;

beforeEach(() => {
  fakes = installRecordingFakes();
});

afterEach(() => {
  fakes.restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const errorOf = async (promise: Promise<unknown>): Promise<AudioKitError> => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AudioKitError);
  return error as AudioKitError;
};

const expectReadyToRetry = async (recorder: AudioRecorder): Promise<void> => {
  expect(recorder.recording).toBeNull();
  const recording = await recorder.start();
  expect(recording.status).toBe("recording");
};

describe("isRecordingSupported", () => {
  it("needs both getUserMedia and MediaRecorder", () => {
    expect(isRecordingSupported()).toBe(true);

    vi.stubGlobal("MediaRecorder", undefined);
    expect(isRecordingSupported()).toBe(false);
    vi.unstubAllGlobals();
    expect(isRecordingSupported()).toBe(true);

    fakes.restore();
    expect(isRecordingSupported()).toBe(false);
  });
});

describe("start", () => {
  it("resolves with the active recording", async () => {
    const recorder = createAudioRecorder();
    expect(recorder.recording).toBeNull();

    const recording = await recorder.start();

    expect(recorder.recording).toBe(recording);
    expect(recording.status).toBe("recording");
    expect(fakes.recorder.state).toBe("recording");
  });

  it("asks for any microphone by default and passes the constraints", async () => {
    await createAudioRecorder().start();
    await createAudioRecorder({ constraints: { echoCancellation: false } }).start();

    expect(fakes.requests.map(({ constraints }) => constraints)).toEqual([
      { audio: true },
      { audio: { echoCancellation: false } },
    ]);
  });

  it("passes the chosen format and the bit rate to MediaRecorder", async () => {
    fakes.supportedTypes = ["audio/webm;codecs=opus", "audio/ogg"];
    await createAudioRecorder({ mimeType: "audio/ogg", bitsPerSecond: 32_000 }).start();

    expect(fakes.recorder.options.mimeType).toBe("audio/ogg");
    expect(fakes.recorder.options.audioBitsPerSecond).toBe(32_000);
  });

  it("uses the given id, or a new unique one", async () => {
    const recorder = createAudioRecorder();
    const named = await recorder.start({ id: "note-1" });
    await named.stop();
    const first = await recorder.start();
    await first.stop();
    const second = await recorder.start();

    expect(named.id).toBe("note-1");
    expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/);
    expect(second.id).not.toBe(first.id);
  });

  it("chooses the id before asking for the microphone", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const requestsBefore: number[] = [];
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      requestsBefore.push(fakes.requests.length);
      return id;
    });

    const recording = await createAudioRecorder().start();

    expect(recording.id).toBe(id);
    expect(requestsBefore).toEqual([0]);
    expect(fakes.requests).toHaveLength(1);
  });

  it("returns the same promise while waiting for the microphone", async () => {
    fakes.autoGrant = false;
    const recorder = createAudioRecorder();

    const first = recorder.start();
    const second = recorder.start();

    expect(second).toBe(first);
    expect(fakes.requests).toHaveLength(1);
    fakes.requests[0]?.grant();
    expect(await first).toBe(recorder.recording);
    expect(fakes.recorders).toHaveLength(1);
  });

  it("rejects with INVALID_STATE until the active recording has ended", async () => {
    fakes.stopMode = "manual";
    const recorder = createAudioRecorder();
    const recording = await recorder.start();

    expect((await errorOf(recorder.start())).code).toBe("INVALID_STATE");
    expect(recording.status).toBe("recording");

    recording.stop();
    expect((await errorOf(recorder.start())).code).toBe("INVALID_STATE");

    fakes.recorder.flush();
    expect(recording.status).toBe("completed");
    await expectReadyToRetry(recorder);
  });

  it("reports an unhandled failure as an unhandled rejection", async () => {
    fakes.autoGrant = false;
    const reasons = await collectUnhandledRejections(() => {
      createAudioRecorder().start();
      fakes.requests[0]?.deny(new DOMException("no", "NotAllowedError"));
    });

    expect(reasons).toEqual([expect.objectContaining({ code: "PERMISSION_DENIED" })]);
  });
});

describe("start errors", () => {
  it.each<[string, AudioKitErrorCode]>([
    ["NotAllowedError", "PERMISSION_DENIED"],
    ["SecurityError", "PERMISSION_DENIED"],
    ["NotFoundError", "MICROPHONE_NOT_FOUND"],
    ["OverconstrainedError", "MICROPHONE_NOT_FOUND"],
    ["NotReadableError", "MICROPHONE_UNAVAILABLE"],
    ["AbortError", "MICROPHONE_UNAVAILABLE"],
  ])("maps %s of getUserMedia to %s", async (name, code) => {
    fakes.autoGrant = false;
    const recorder = createAudioRecorder();
    const starting = recorder.start();
    const cause = new DOMException("failure", name);
    fakes.requests[0]?.deny(cause);

    const error = await errorOf(starting);

    expect(error.code).toBe(code);
    expect(error.cause).toBe(cause);
    fakes.autoGrant = true;
    await expectReadyToRetry(recorder);
  });

  it("rejects with UNSUPPORTED without MediaRecorder", async () => {
    vi.stubGlobal("MediaRecorder", undefined);

    expect((await errorOf(createAudioRecorder().start())).code).toBe("UNSUPPORTED");
    expect(fakes.requests).toHaveLength(0);
  });

  it("rejects with UNSUPPORTED without getUserMedia", async () => {
    fakes.restore();

    expect((await errorOf(createAudioRecorder().start())).code).toBe("UNSUPPORTED");
  });

  it.each(["constructorError", "startError"] as const)(
    "rejects with RECORDING_FAILED on a MediaRecorder %s and stops the microphone",
    async (failure) => {
      const cause = new DOMException("failure", "NotSupportedError");
      fakes[failure] = cause;
      const recorder = createAudioRecorder();
      const listener = vi.fn();
      recorder.subscribe(listener);

      const error = await errorOf(recorder.start());

      expect(error.code).toBe("RECORDING_FAILED");
      expect(error.cause).toBe(cause);
      expect(fakes.requests[0]?.stream.track.readyState).toBe("ended");
      expect(listener.mock.calls).toEqual([[null]]);
      fakes[failure] = undefined;
      await expectReadyToRetry(recorder);
    },
  );
});

describe("options", () => {
  it.each([
    ["maxDuration", 0],
    ["maxDuration", -1],
    ["maxDuration", Number.POSITIVE_INFINITY],
    ["maxDuration", Number.NaN],
    ["maxSize", 0],
    ["maxSize", Number.POSITIVE_INFINITY],
    ["bitsPerSecond", 0],
    ["bitsPerSecond", Number.POSITIVE_INFINITY],
    ["minDuration", -1],
    ["minDuration", Number.NaN],
  ])("createAudioRecorder() throws INVALID_OPTION for %s = %d", (name, value) => {
    expect(() => createAudioRecorder({ [name]: value })).toThrow(
      expect.objectContaining({ name: "AudioKitError", code: "INVALID_OPTION" }),
    );
  });

  it.each([
    ["maxDuration", 0],
    ["maxDuration", Number.POSITIVE_INFINITY],
    ["maxSize", -5],
    ["maxSize", Number.NaN],
  ])("start() rejects with INVALID_OPTION for %s = %d", async (name, value) => {
    const recorder = createAudioRecorder();

    expect((await errorOf(recorder.start({ [name]: value }))).code).toBe("INVALID_OPTION");
    expect(fakes.requests).toHaveLength(0);
    await expectReadyToRetry(recorder);
  });

  it("accepts a zero minDuration", () => {
    expect(() => createAudioRecorder({ minDuration: 0 })).not.toThrow();
  });
});

describe("stop", () => {
  it("resolves with null when nothing is active", async () => {
    await expect(createAudioRecorder().stop()).resolves.toBeNull();
  });

  it("finishes the active recording and resolves with its file", async () => {
    const recorder = createAudioRecorder();
    const recording = await recorder.start();

    const file = await recorder.stop();

    expect(file).toBeInstanceOf(File);
    expect(file).toBe(recording.file);
    expect(recorder.recording).toBeNull();
  });

  it("cancels a start that waits for the microphone", async () => {
    fakes.autoGrant = false;
    const recorder = createAudioRecorder();
    const listener = vi.fn();
    recorder.subscribe(listener);
    const starting = recorder.start();

    await expect(recorder.stop()).resolves.toBeNull();
    expect((await errorOf(starting)).code).toBe("ABORTED");

    const request = fakes.requests[0];
    expect(request?.stream.track.readyState).toBe("live");
    request?.grant();
    await settle();
    expect(request?.stream.track.readyState).toBe("ended");
    expect(fakes.recorders).toHaveLength(0);
    expect(recorder.recording).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("cancels a start whose microphone was granted in the same task", async () => {
    fakes.autoGrant = false;
    const recorder = createAudioRecorder();
    const starting = recorder.start();
    fakes.requests[0]?.grant();
    recorder.stop();

    expect((await errorOf(starting)).code).toBe("ABORTED");
    await settle();
    expect(fakes.requests[0]?.stream.track.readyState).toBe("ended");
    expect(recorder.recording).toBeNull();
  });

  it("ignores a late failure of a cancelled start", async () => {
    fakes.autoGrant = false;
    const recorder = createAudioRecorder();
    const cancelled = errorOf(recorder.start());
    recorder.stop();
    const starting = recorder.start();
    fakes.requests[0]?.deny(new DOMException("no", "NotAllowedError"));
    await settle();

    expect((await cancelled).code).toBe("ABORTED");
    expect(recorder.start()).toBe(starting);
    fakes.requests[1]?.grant();
    expect((await starting).status).toBe("recording");
  });

  it.each([
    ["after", [1, 0]],
    ["before", [0, 1]],
  ])(
    "keeps the next start independent when the cancelled stream arrives %s it",
    async (_, order) => {
      fakes.autoGrant = false;
      const recorder = createAudioRecorder();
      const cancelled = recorder.start({ id: "old" });
      recorder.stop();
      const starting = recorder.start({ id: "new" });
      expect(starting).not.toBe(cancelled);
      expect((await errorOf(cancelled)).code).toBe("ABORTED");

      for (const index of order) {
        fakes.requests[index]?.grant();
        await settle();
      }

      const recording = await starting;
      expect(recording.id).toBe("new");
      expect(recorder.recording).toBe(recording);
      expect(recording.status).toBe("recording");
      expect(fakes.recorders).toHaveLength(1);
      expect(fakes.requests[0]?.stream.track.readyState).toBe("ended");
      expect(fakes.requests[1]?.stream.track.readyState).toBe("live");
    },
  );
});

describe("subscribe", () => {
  it("reports the active recording at once, when it starts and when it ends", async () => {
    fakes.stopMode = "manual";
    const recorder = createAudioRecorder();
    const values: (Recording | null)[] = [];
    recorder.subscribe((recording) => values.push(recording));
    expect(values).toEqual([null]);

    const recording = await recorder.start();
    recording.pause();
    recording.resume();
    recording.mute();
    recording.stop();
    expect(values).toHaveLength(2);
    expect(values[1]).toBe(recording);

    fakes.recorder.flush();
    expect(values).toHaveLength(3);
    expect(values[2]).toBeNull();
  });

  it("stops after unsubscribing", async () => {
    const recorder = createAudioRecorder();
    const listener = vi.fn();
    recorder.subscribe(listener)();

    await recorder.start();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("lets a listener cancel the recording that has just started", async () => {
    const recorder = createAudioRecorder();
    recorder.subscribe((recording) => recording?.cancel());
    const values: (Recording | null)[] = [];
    recorder.subscribe((recording) => values.push(recording));

    const recording = await recorder.start();

    expect(recording.status).toBe("cancelled");
    expect(recorder.recording).toBeNull();
    expect(values.at(-1)).toBeNull();
    expect(fakes.track.readyState).toBe("ended");
  });
});

describe("restarting", () => {
  it("allows start() from a recording listener", async () => {
    const recorder = createAudioRecorder();
    const first = await recorder.start();
    let next: Promise<Recording> | undefined;
    first.subscribe(({ completed }) => {
      if (completed) next = recorder.start({ id: "next" });
    });

    await first.stop();
    const second = await next;

    expect(second?.id).toBe("next");
    expect(recorder.recording).toBe(second);
  });

  it("allows start() from a recorder listener", async () => {
    const recorder = createAudioRecorder();
    const first = await recorder.start();
    let next: Promise<Recording> | undefined;
    recorder.subscribe((recording) => {
      if (recording === null) next = recorder.start({ id: "next" });
    });

    await first.stop();
    const second = await next;

    expect(second?.id).toBe("next");
    expect(recorder.recording).toBe(second);
  });

  it("allows start() right after afterFinish()", async () => {
    const recorder = createAudioRecorder();
    const first = await recorder.start();
    const next = first.afterFinish().then(() => recorder.start());
    first.stop();

    expect((await next).status).toBe("recording");
  });
});

describe("methods", () => {
  it("work when destructured", async () => {
    const { start, stop, subscribe } = createAudioRecorder();
    const listener = vi.fn();
    subscribe(listener);

    const recording = await start();

    expect(await stop()).toBe(recording.file);
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

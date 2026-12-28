import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioRecorder } from "../src/recorder";
import type { Recording, RecordingStatus } from "../src/types";
import {
  type RecordingFakes,
  collectUnhandledRejections,
  installRecordingFakes,
  settle,
  useFakeClock,
} from "./helpers/recording";

let fakes: RecordingFakes;

beforeEach(() => {
  fakes = installRecordingFakes();
  fakes.stopMode = "manual";
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
  fakes.restore();
  vi.restoreAllMocks();
});

const readText = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    vi.useRealTimers();
    reader.readAsText(blob);
  });

const track = (recording: Recording): RecordingStatus[] => {
  const statuses: RecordingStatus[] = [];
  recording.subscribe(({ status }) => statuses.push(status));
  return statuses;
};

const isPending = async (promise: Promise<unknown>): Promise<boolean> => {
  let pending = true;
  promise.then(
    () => {
      pending = false;
    },
    () => {
      pending = false;
    },
  );
  await settle();
  return pending;
};

describe("a new recording", () => {
  it("has its initial values", async () => {
    const recording = await createAudioRecorder().start({ id: "note" });

    expect({ ...recording }).toMatchObject({
      id: "note",
      status: "recording",
      duration: 0,
      muted: false,
      level: 0,
      completed: false,
      file: null,
      finishReason: null,
    });
  });
});

describe("duration", () => {
  it("is measured every 50 ms and stable in between", async () => {
    const recording = await createAudioRecorder().start();
    const listener = vi.fn();
    recording.subscribe(listener);
    listener.mockClear();

    vi.advanceTimersByTime(49);
    expect(recording.duration).toBe(0);
    expect(listener).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(recording.duration).toBeCloseTo(0.05);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(recording);

    vi.advanceTimersByTime(950);
    expect(recording.duration).toBeCloseTo(1);
    expect(listener).toHaveBeenCalledTimes(20);
  });

  it("is updated without subscribers", async () => {
    const recording = await createAudioRecorder().start();

    vi.advanceTimersByTime(500);

    expect(recording.duration).toBeCloseTo(0.5);
  });

  it("does not include pauses and is exact on every status change", async () => {
    const recording = await createAudioRecorder().start();
    vi.advanceTimersByTime(1020);
    recording.pause();
    expect(recording.duration).toBeCloseTo(1.02);

    vi.advanceTimersByTime(5000);
    expect(recording.duration).toBeCloseTo(1.02);

    recording.resume();
    vi.advanceTimersByTime(510);
    recording.stop();
    expect(recording.duration).toBeCloseTo(1.53);

    vi.advanceTimersByTime(300);
    fakes.recorder.flush();
    expect(recording.duration).toBeCloseTo(1.53);
  });
});

describe("pause and resume", () => {
  it("control MediaRecorder and notify", async () => {
    const recording = await createAudioRecorder().start();
    const statuses = track(recording);

    recording.pause();
    expect(recording.status).toBe("paused");
    expect(fakes.recorder.state).toBe("paused");

    recording.resume();
    expect(recording.status).toBe("recording");
    expect(fakes.recorder.state).toBe("recording");
    expect(statuses).toEqual(["recording", "paused", "recording"]);
  });

  it("do nothing in an unsuitable status", async () => {
    const recording = await createAudioRecorder().start();
    const statuses = track(recording);

    recording.resume();
    recording.pause();
    recording.pause();
    recording.stop();
    recording.pause();
    recording.resume();

    expect(statuses).toEqual(["recording", "paused", "finishing"]);
  });

  it("do nothing when MediaRecorder has stopped but its event is still on the way", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.state = "inactive";

    expect(() => recording.pause()).not.toThrow();
    expect(recording.status).toBe("recording");
  });
});

describe("mute and unmute", () => {
  it("switch the tracks while the time goes on", async () => {
    const recording = await createAudioRecorder().start();
    const values: boolean[] = [];
    recording.subscribe(({ muted }) => values.push(muted));

    recording.mute();
    recording.mute();
    expect(recording.muted).toBe(true);
    expect(fakes.track.enabled).toBe(false);
    expect(values).toEqual([false, true]);

    vi.advanceTimersByTime(1000);
    expect(recording.duration).toBeCloseTo(1);
    expect(recording.status).toBe("recording");

    recording.unmute();
    expect(recording.muted).toBe(false);
    expect(fakes.track.enabled).toBe(true);
  });
});

describe("stop", () => {
  it("is completed only when the file is ready", async () => {
    const recording = await createAudioRecorder().start({ id: "note-1" });
    const seen: [RecordingStatus, boolean, boolean][] = [];
    recording.subscribe(({ status, completed, file }) =>
      seen.push([status, completed, file !== null]),
    );

    const stopping = recording.stop();
    expect(recording.status).toBe("finishing");
    expect(recording.finishReason).toBe("stopped");
    expect(recording.completed).toBe(false);
    expect(recording.file).toBeNull();
    expect(await isPending(stopping)).toBe(true);

    fakes.recorder.emitData("first ");
    expect(recording.completed).toBe(false);
    expect(recording.file).toBeNull();

    fakes.recorder.emitData("second");
    fakes.recorder.emitStop();
    expect(recording.status).toBe("completed");
    expect(recording.completed).toBe(true);
    expect(await stopping).toBe(recording.file);
    expect(seen).toEqual([
      ["recording", false, false],
      ["finishing", false, false],
      ["completed", true, true],
    ]);
    expect(await readText(recording.file as File)).toBe("first second");
  });

  it.each([
    ["audio/webm;codecs=opus", "note.webm"],
    ["audio/mp4", "note.m4a"],
  ])("names a file of type %s as %s", async (type, name) => {
    fakes.supportedTypes = [type];
    fakes.clearMimeTypeOnStop = true;
    const recording = await createAudioRecorder().start({ id: "note" });
    recording.stop();
    fakes.recorder.flush();

    expect(recording.file).toBeInstanceOf(File);
    expect(recording.file?.name).toBe(name);
    expect(recording.file?.type).toBe(type);
  });

  it("uses the type picked by the browser when none of the formats is supported", async () => {
    fakes.supportedTypes = [];
    fakes.browserMimeType = "audio/aac";
    fakes.clearMimeTypeOnStop = true;
    const recording = await createAudioRecorder().start({ id: "note" });
    recording.stop();
    fakes.recorder.flush();

    expect(recording.file?.name).toBe("note.aac");
    expect(recording.file?.type).toBe("audio/aac");
  });

  it("works while paused and can be repeated", async () => {
    const recording = await createAudioRecorder().start();
    recording.pause();

    const first = recording.stop();
    const second = recording.stop();
    expect(fakes.recorder.stopCalls).toBe(1);
    fakes.recorder.flush();

    expect(await first).toBe(recording.file);
    expect(await second).toBe(recording.file);
    expect(await recording.stop()).toBe(recording.file);
    expect(recording.finishReason).toBe("stopped");
  });

  it("can be called by a listener during a notification", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(({ status }) => {
      if (status === "paused") recording.stop();
    });
    const statuses = track(recording);

    recording.pause();
    fakes.recorder.flush();

    expect(statuses).toEqual(["recording", "finishing", "completed"]);
  });

  it("can be called by a listener while the time is updated", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(({ duration }) => {
      if (duration >= 0.1) recording.stop();
    });

    vi.advanceTimersByTime(1000);
    expect(recording.status).toBe("finishing");
    expect(recording.duration).toBeCloseTo(0.1);
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
  });
});

describe("pause from a listener", () => {
  it("stops the clock at once", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(({ duration, status }) => {
      if (duration >= 0.1 && status === "recording") recording.pause();
    });

    vi.advanceTimersByTime(1000);

    expect(recording.status).toBe("paused");
    expect(recording.duration).toBeCloseTo(0.1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("interruption", () => {
  it("keeps the data of error → dataavailable → stop", async () => {
    const recording = await createAudioRecorder().start();
    const finished = recording.afterFinish();

    fakes.recorder.emitError(new Error("device failure"));
    expect(recording.status).toBe("finishing");
    expect(recording.finishReason).toBe("interrupted");
    fakes.recorder.emitData("saved");
    fakes.recorder.emitStop();

    expect(recording.status).toBe("completed");
    expect(await finished).toBe(recording.file);
    expect(vi.getTimerCount()).toBe(0);
    expect(await readText(recording.file as File)).toBe("saved");
  });

  it("finishes 1000 ms after an error without stop", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.emitData("saved");
    fakes.recorder.emitError(new Error("device failure"));

    vi.advanceTimersByTime(999);
    expect(recording.status).toBe("finishing");
    vi.advanceTimersByTime(1);

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("interrupted");
    expect(fakes.track.readyState).toBe("ended");
    expect(await readText(recording.file as File)).toBe("saved");
  });

  it("does not extend the wait when the track ends after the error", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.emitData("saved");
    fakes.recorder.emitError(new Error("device failure"));
    vi.advanceTimersByTime(600);
    fakes.track.disconnect();
    vi.advanceTimersByTime(400);

    expect(recording.status).toBe("completed");
  });

  it("stops MediaRecorder synchronously when the track ends", async () => {
    const recording = await createAudioRecorder().start();

    fakes.track.disconnect();
    expect(fakes.recorder.stopCalls).toBe(1);
    expect(recording.status).toBe("finishing");
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("interrupted");
  });

  it("does not stop an inactive MediaRecorder when the track ends", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.state = "inactive";

    fakes.track.disconnect();
    expect(fakes.recorder.stopCalls).toBe(0);
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
  });

  it("finishes 1000 ms after the track ended without stop", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.emitData("saved");
    fakes.track.disconnect();

    vi.advanceTimersByTime(1000);

    expect(recording.status).toBe("completed");
  });

  it("treats an unexpected stop as an interruption", async () => {
    const recording = await createAudioRecorder().start();
    vi.advanceTimersByTime(320);

    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("interrupted");
    expect(recording.duration).toBeCloseTo(0.32);
  });

  it("keeps the first finishReason and limits the wait when stop() is followed by an error", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.emitData("saved");
    recording.stop();
    fakes.recorder.emitError(new Error("device failure"));

    vi.advanceTimersByTime(1000);

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("stopped");
  });

  it("does not hang when stop() finds MediaRecorder already inactive", async () => {
    const recording = await createAudioRecorder().start();
    fakes.recorder.emitData("saved");
    fakes.recorder.state = "inactive";
    recording.stop();

    vi.advanceTimersByTime(1000);

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("stopped");
  });
});

describe("a recording without data", () => {
  const breakRecording = async (): Promise<Recording> => {
    fakes.finalData = "";
    return createAudioRecorder().start();
  };

  it("fails, and stop() rejects with RECORDING_FAILED", async () => {
    const recording = await breakRecording();
    const statuses = track(recording);
    const stopping = recording.stop();
    fakes.recorder.flush();

    await expect(stopping).rejects.toMatchObject({
      name: "AudioKitError",
      code: "RECORDING_FAILED",
    });
    await expect(recording.stop()).rejects.toMatchObject({ code: "RECORDING_FAILED" });
    await expect(recording.afterFinish()).rejects.toMatchObject({ code: "RECORDING_FAILED" });
    expect(statuses).toEqual(["recording", "finishing", "failed"]);
    expect(recording.completed).toBe(false);
    expect(recording.file).toBeNull();
  });

  it("keeps the MediaRecorder error as the cause", async () => {
    const recording = await breakRecording();
    const cause = new Error("device failure");
    const finished = recording.afterFinish();
    fakes.recorder.emitError(cause);
    fakes.recorder.flush();

    await expect(finished).rejects.toMatchObject({ code: "RECORDING_FAILED", cause });
  });

  it("gives no unhandled rejection from recording.stop() and recorder.stop()", async () => {
    fakes.finalData = "";
    const recorder = createAudioRecorder();
    const recording = await recorder.start();

    const reasons = await collectUnhandledRejections(() => {
      recording.stop();
      recorder.stop();
      fakes.recorder.flush();
      recording.stop();
    });

    expect(recording.status).toBe("failed");
    expect(reasons).toEqual([]);
  });

  it("gives an unhandled rejection from afterFinish()", async () => {
    const recording = await breakRecording();

    const reasons = await collectUnhandledRejections(() => {
      recording.afterFinish();
      recording.stop();
      fakes.recorder.flush();
    });

    expect(reasons).toEqual([expect.objectContaining({ code: "RECORDING_FAILED" })]);
  });
});

describe("afterFinish", () => {
  it("resolves when called before, during and after finishing", async () => {
    const recording = await createAudioRecorder().start();
    const before = recording.afterFinish();
    recording.stop();
    const during = recording.afterFinish();
    expect(await isPending(before)).toBe(true);
    expect(await isPending(during)).toBe(true);

    fakes.recorder.flush();

    expect(recording.file).toBeInstanceOf(File);
    expect(await before).toBe(recording.file);
    expect(await during).toBe(recording.file);
    expect(await recording.afterFinish()).toBe(recording.file);
  });

  it("resolves after the listeners of the recording and then of the recorder", async () => {
    const recorder = createAudioRecorder();
    const recording = await recorder.start();
    const order: string[] = [];
    recorder.subscribe((active) => {
      if (active === null) order.push("recorder");
    });
    recording.subscribe(({ completed }) => {
      if (completed) order.push(`recording, active: ${recorder.recording !== null}`);
    });
    const finished = recording.afterFinish().then(() => order.push("afterFinish"));
    recording.stop();
    fakes.recorder.flush();
    await finished;

    expect(order).toEqual(["recording, active: false", "recorder", "afterFinish"]);
  });
});

describe("subscribe", () => {
  it("returns a function that stops the notifications of an active recording", async () => {
    const recording = await createAudioRecorder().start();
    const listener = vi.fn();
    const other = vi.fn();
    const unsubscribe = recording.subscribe(listener);
    recording.subscribe(other);
    vi.advanceTimersByTime(50);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    vi.advanceTimersByTime(50);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(3);
  });
});

describe("cancel", () => {
  const prepare: Record<"recording" | "paused" | "finishing", (recording: Recording) => void> = {
    recording: () => {},
    paused: (recording) => recording.pause(),
    finishing: (recording) => {
      recording.stop();
    },
  };

  it.each(["recording", "paused", "finishing"] as const)("discards while %s", async (status) => {
    const recorder = createAudioRecorder();
    const recording = await recorder.start();
    fakes.recorder.emitData("data");
    const finished = recording.afterFinish();
    prepare[status](recording);
    expect(recording.status).toBe(status);
    const statuses = track(recording);

    recording.cancel();
    expect(recording.status).toBe("cancelled");
    expect(recording.finishReason).toBeNull();
    expect(recorder.recording).toBeNull();
    expect(fakes.recorder.state).toBe("inactive");
    expect(await finished).toBeNull();
    expect(await recording.stop()).toBeNull();

    fakes.recorder.flush();
    vi.advanceTimersByTime(5000);
    expect(recording.status).toBe("cancelled");
    expect(recording.file).toBeNull();
    expect(recording.completed).toBe(false);
    expect(statuses).toEqual([status, "cancelled"]);
  });

  it("does nothing for a completed recording", async () => {
    const recording = await createAudioRecorder().start();
    recording.stop();
    fakes.recorder.flush();
    const { file } = recording;

    recording.cancel();

    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("stopped");
    expect(recording.file).toBe(file);
  });

  it("does nothing for a failed or cancelled recording", async () => {
    fakes.finalData = "";
    const recorder = createAudioRecorder();
    const failed = await recorder.start();
    failed.stop();
    fakes.recorder.flush();
    failed.cancel();
    expect(failed.status).toBe("failed");
    expect(failed.finishReason).toBe("stopped");

    const cancelled = await recorder.start();
    cancelled.cancel();
    const listener = vi.fn();
    recorder.subscribe(listener);
    cancelled.cancel();
    expect(cancelled.status).toBe("cancelled");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("can be called by a listener while the recording is finishing", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(({ status }) => {
      if (status === "finishing") recording.cancel();
    });
    const statuses = track(recording);

    const stopping = recording.stop();
    fakes.recorder.flush();

    expect(await stopping).toBeNull();
    expect(statuses).toEqual(["recording", "cancelled"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("can be called by a listener after an error", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(({ status }) => {
      if (status === "finishing") recording.cancel();
    });

    fakes.recorder.emitError(new Error("device failure"));
    vi.advanceTimersByTime(2000);

    expect(recording.status).toBe("cancelled");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a finished recording", () => {
  const finish = async (): Promise<Recording> => {
    const recording = await createAudioRecorder().start();
    recording.stop();
    fakes.recorder.flush();
    return recording;
  };

  it("ignores pause, resume and mute", async () => {
    const recording = await finish();

    recording.pause();
    expect(recording.status).toBe("completed");
    recording.resume();
    expect(recording.status).toBe("completed");
    recording.mute();
    expect(recording.muted).toBe(false);
    expect(fakes.track.enabled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores unmute when it was muted", async () => {
    const recording = await createAudioRecorder().start();
    recording.mute();
    recording.stop();
    fakes.recorder.flush();

    recording.unmute();

    expect(recording.muted).toBe(true);
    expect(fakes.track.enabled).toBe(false);
  });

  it("calls a new listener once", async () => {
    const recording = await finish();
    const listener = vi.fn();

    const unsubscribe = recording.subscribe(listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(recording);
    expect(unsubscribe).not.toThrow();
  });

  it.each([
    ["stop", "completed"],
    ["cancel", "cancelled"],
  ] as const)("has released everything when %s() notifies about %s", async (action, status) => {
    const recording = await createAudioRecorder({ maxDuration: 60 }).start();
    const seen: unknown[] = [];
    recording.subscribe((current) => {
      if (current.status !== status) return;
      seen.push([fakes.track.readyState, fakes.context.state, vi.getTimerCount()]);
    });
    vi.advanceTimersByTime(200);

    recording[action]();
    if (action === "stop") fakes.recorder.flush();

    expect(seen).toEqual([["ended", "closed", 0]]);
  });

  it.each(["stop", "cancel"] as const)("releases everything after %s()", async (action) => {
    const removeListener = vi.spyOn(document, "removeEventListener");
    const addListener = vi.spyOn(document, "addEventListener");
    const recording = await createAudioRecorder({ maxDuration: 60 }).start();
    recording.subscribe(() => {});
    const added = addListener.mock.calls.filter(([type]) => type === "visibilitychange");
    expect(added).toHaveLength(1);
    expect(fakes.context.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);

    recording[action]();
    if (action === "stop") fakes.recorder.flush();

    expect(fakes.track.readyState).toBe("ended");
    expect(vi.getTimerCount()).toBe(0);
    expect(fakes.context.state).toBe("closed");
    expect(fakes.context.close).toHaveBeenCalledTimes(1);
    const removed = removeListener.mock.calls.filter(([type]) => type === "visibilitychange");
    expect(removed.map(([, listener]) => listener)).toEqual(added.map(([, listener]) => listener));
  });
});

describe("methods", () => {
  it("work when destructured", async () => {
    const recording = await createAudioRecorder().start();
    const { pause, resume, mute, unmute, stop, subscribe, afterFinish, cancel } = recording;
    const listener = vi.fn();
    subscribe(listener);

    pause();
    expect(recording.status).toBe("paused");
    resume();
    expect(recording.status).toBe("recording");
    mute();
    expect(recording.muted).toBe(true);
    unmute();
    expect(recording.muted).toBe(false);
    const finished = afterFinish();
    const stopping = stop();
    fakes.recorder.flush();
    cancel();

    expect(await stopping).toBe(recording.file);
    expect(await finished).toBe(recording.file);
    expect(listener).toHaveBeenCalledTimes(7);
  });

  it("cancel works when destructured", async () => {
    const recording = await createAudioRecorder().start();
    const { cancel } = recording;

    cancel();

    expect(recording.status).toBe("cancelled");
  });
});

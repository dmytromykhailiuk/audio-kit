import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioRecorder } from "../src/recorder";
import { type RecordingFakes, installRecordingFakes, useFakeClock } from "./helpers/recording";

let fakes: RecordingFakes;

beforeEach(() => {
  fakes = installRecordingFakes();
  fakes.stopMode = "manual";
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
  fakes.restore();
});

describe("maxDuration", () => {
  it("finishes the recording in time", async () => {
    const recording = await createAudioRecorder({ maxDuration: 2 }).start();

    vi.advanceTimersByTime(1999);
    expect(recording.status).toBe("recording");
    vi.advanceTimersByTime(1);
    expect(recording.status).toBe("finishing");
    expect(recording.finishReason).toBe("max-duration");
    expect(recording.duration).toBeCloseTo(2);

    fakes.recorder.flush();
    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("max-duration");
  });

  it("does not count a pause in the middle", async () => {
    const recording = await createAudioRecorder({ maxDuration: 2 }).start();
    vi.advanceTimersByTime(1510);
    recording.pause();
    vi.advanceTimersByTime(60_000);
    expect(recording.status).toBe("paused");

    recording.resume();
    vi.advanceTimersByTime(489);
    expect(recording.status).toBe("recording");
    vi.advanceTimersByTime(1);

    expect(recording.status).toBe("finishing");
    expect(recording.finishReason).toBe("max-duration");
    expect(recording.duration).toBeCloseTo(2);
  });

  it("supports limits longer than the longest browser timer", async () => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const recording = await createAudioRecorder({ maxDuration: 3_000_000 }).start();
    vi.advanceTimersByTime(1000);
    const delays = timeouts.mock.calls.map(([, delay]) => delay);
    timeouts.mockRestore();

    expect(recording.status).toBe("recording");
    expect(delays).toEqual([2 ** 31 - 1]);
  });

  it("is overridden by start()", async () => {
    const recording = await createAudioRecorder({ maxDuration: 60 }).start({ maxDuration: 1 });

    vi.advanceTimersByTime(1000);

    expect(recording.finishReason).toBe("max-duration");
  });

  it("is unlimited by default", async () => {
    const recording = await createAudioRecorder().start();

    vi.advanceTimersByTime(3_600_000);

    expect(recording.status).toBe("recording");
  });
});

describe("maxSize", () => {
  it("records in one-second chunks only when it is set", async () => {
    await createAudioRecorder().start();
    expect(fakes.recorder.timeslice).toBeUndefined();

    await createAudioRecorder({ maxSize: 100 }).start();
    expect(fakes.recorder.timeslice).toBe(1000);

    await createAudioRecorder().start({ maxSize: 100 });
    expect(fakes.recorder.timeslice).toBe(1000);
  });

  it("finishes when the collected data reaches the limit and keeps all of it", async () => {
    const recording = await createAudioRecorder({ maxSize: 10 }).start();

    fakes.recorder.emitData("123456");
    expect(recording.status).toBe("recording");
    fakes.recorder.emitData("1234");
    expect(recording.status).toBe("finishing");
    expect(recording.finishReason).toBe("max-size");

    fakes.recorder.finalData = "123";
    fakes.recorder.flush();
    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("max-size");
    expect(recording.file?.size).toBe(13);
  });

  it("is overridden by start()", async () => {
    const recording = await createAudioRecorder({ maxSize: 1000 }).start({ maxSize: 5 });

    fakes.recorder.emitData("12345");

    expect(recording.finishReason).toBe("max-size");
  });
});

describe("minDuration", () => {
  it("cancels a shorter recording", async () => {
    const recorder = createAudioRecorder({ minDuration: 1 });
    const recording = await recorder.start();
    vi.advanceTimersByTime(999);
    const stopping = recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("cancelled");
    expect(recording.file).toBeNull();
    expect(recording.completed).toBe(false);
    expect(recorder.recording).toBeNull();
    expect(await stopping).toBeNull();
  });

  it("keeps a recording of exactly this length", async () => {
    const recording = await createAudioRecorder({ minDuration: 1 }).start();
    vi.advanceTimersByTime(1000);
    recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
  });

  it("is checked before the empty data", async () => {
    fakes.finalData = "";
    const recording = await createAudioRecorder({ minDuration: 1 }).start();
    const finished = recording.afterFinish();
    fakes.recorder.emitError(new Error("device failure"));
    fakes.recorder.flush();

    expect(recording.status).toBe("cancelled");
    expect(await finished).toBeNull();
  });

  it("does not count pauses", async () => {
    const recording = await createAudioRecorder({ minDuration: 1 }).start();
    vi.advanceTimersByTime(500);
    recording.pause();
    vi.advanceTimersByTime(5000);
    recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("cancelled");
  });

  it("keeps very short recordings by default", async () => {
    const recording = await createAudioRecorder().start();
    recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
  });
});

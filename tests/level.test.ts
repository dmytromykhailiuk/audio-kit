import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioRecorder } from "../src/recorder";
import {
  type RecordingFakes,
  collectUnhandledRejections,
  installRecordingFakes,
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
});

const finish = (recording: { stop(): unknown }): void => {
  recording.stop();
  fakes.recorder.flush();
};

describe("AudioContext", () => {
  it("is not created without subscribe() or reading level", async () => {
    const recording = await createAudioRecorder().start();
    vi.advanceTimersByTime(1000);
    recording.pause();
    recording.resume();
    expect(recording.duration).toBeCloseTo(1);
    finish(recording);

    expect(fakes.contexts).toHaveLength(0);
  });

  it("is created once by the first subscribe()", async () => {
    const recording = await createAudioRecorder().start();

    recording.subscribe(() => {});
    recording.subscribe(() => {});
    expect(recording.level).toBe(0);

    expect(fakes.contexts).toHaveLength(1);
    expect(fakes.context.createMediaStreamSource).toHaveBeenCalledWith(fakes.recorder.stream);
  });

  it("is created by the first reading of level", async () => {
    const recording = await createAudioRecorder().start();

    expect(recording.level).toBe(0);
    expect(fakes.contexts).toHaveLength(1);
    fakes.context.amplitude = 1;
    vi.advanceTimersByTime(50);

    expect(recording.level).toBe(1);
  });

  it("is not created for a finished recording", async () => {
    const recording = await createAudioRecorder().start();
    finish(recording);

    recording.subscribe(() => {});

    expect(recording.level).toBe(0);
    expect(fakes.contexts).toHaveLength(0);
  });

  it.each(["suspended", "interrupted"] as const)(
    "is resumed without waiting when it is %s",
    async (state) => {
      fakes.audioContextState = state;
      const recording = await createAudioRecorder().start();

      recording.subscribe(() => {});

      expect(fakes.context.resume).toHaveBeenCalledTimes(1);
      expect(recording.status).toBe("recording");
    },
  );

  it.each(["suspended", "interrupted"] as const)(
    "is resumed again when it gets %s later",
    async (state) => {
      const recording = await createAudioRecorder().start();
      recording.subscribe(() => {});
      expect(fakes.context.resume).not.toHaveBeenCalled();

      fakes.context.state = state;
      vi.advanceTimersByTime(50);

      expect(fakes.context.resume).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["audioContextError", "audioSourceError"] as const)(
    "does not affect the recording after %s",
    async (failure) => {
      fakes[failure] = new Error("no audio hardware");
      const recording = await createAudioRecorder().start();
      const listener = vi.fn();
      recording.subscribe(listener);
      vi.advanceTimersByTime(100);

      expect(recording.level).toBe(0);
      expect(recording.duration).toBeCloseTo(0.1);
      expect(listener).toHaveBeenCalledTimes(3);
      finish(recording);
      expect(recording.status).toBe("completed");
    },
  );

  it("does not affect the recording when resume() and close() reject", async () => {
    fakes.audioContextState = "suspended";
    const recording = await createAudioRecorder().start();

    const reasons = await collectUnhandledRejections(() => {
      recording.pause();
      recording.subscribe(() => {});
      fakes.context.resume.mockRejectedValue(new Error("blocked"));
      fakes.context.close.mockRejectedValue(new Error("closed"));
      recording.resume();
      vi.advanceTimersByTime(2000);
      finish(recording);
    });

    expect(fakes.context.resume.mock.calls.length).toBeGreaterThan(1);
    expect(reasons).toEqual([]);
    expect(recording.status).toBe("completed");
  });
});

describe("level", () => {
  it.each([
    [1, 1],
    [2, 1],
    [0.1, 2 / 3],
    [0.01, 1 / 3],
    [0.001, 0],
    [0.0001, 0],
    [0, 0],
  ])("maps the amplitude %d to %d", async (amplitude, expected) => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(() => {});
    fakes.context.amplitude = amplitude;

    vi.advanceTimersByTime(50);

    expect(recording.level).toBeCloseTo(expected);
  });

  it("is the root mean square of a changing signal", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(() => {});
    fakes.context.signal = [0.2, 0, -0.2, 0];

    vi.advanceTimersByTime(50);

    expect(recording.level).toBeCloseTo(0.717, 3);
  });

  it("reaches the listener together with the duration and is stable in between", async () => {
    const recording = await createAudioRecorder().start();
    const seen: [number, number][] = [];
    recording.subscribe(({ level, duration }) => seen.push([level, duration]));

    fakes.context.amplitude = 1;
    vi.advanceTimersByTime(50);
    fakes.context.amplitude = 0.1;
    vi.advanceTimersByTime(30);
    expect(recording.level).toBe(1);
    expect(recording.duration).toBeCloseTo(0.05);
    vi.advanceTimersByTime(20);

    expect(seen).toEqual([
      [0, 0],
      [1, expect.closeTo(0.05)],
      [expect.closeTo(2 / 3), expect.closeTo(0.1)],
    ]);
  });

  it("is 0 while not recording", async () => {
    const recording = await createAudioRecorder().start();
    recording.subscribe(() => {});
    fakes.context.amplitude = 1;
    vi.advanceTimersByTime(50);
    expect(recording.level).toBe(1);

    recording.pause();
    expect(recording.level).toBe(0);
    vi.advanceTimersByTime(200);
    expect(recording.level).toBe(0);

    recording.resume();
    vi.advanceTimersByTime(50);
    expect(recording.level).toBe(1);

    recording.stop();
    expect(recording.level).toBe(0);
    fakes.recorder.flush();
    expect(recording.level).toBe(0);
  });
});

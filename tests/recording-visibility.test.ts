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

describe("pauseWhenHidden", () => {
  it("pauses while the tab is hidden and resumes on return", async () => {
    const recording = await createAudioRecorder().start();
    const listener = vi.fn();
    recording.subscribe(listener);
    vi.advanceTimersByTime(1000);
    listener.mockClear();

    fakes.setHidden(true);
    expect(recording.status).toBe("paused");
    expect(fakes.recorder.state).toBe("paused");
    expect(listener).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);

    fakes.setHidden(false);
    expect(recording.status).toBe("recording");
    expect(fakes.recorder.state).toBe("recording");
    vi.advanceTimersByTime(500);
    expect(recording.duration).toBeCloseTo(1.5);
  });

  it("does not resume a recording paused by hand before the tab was hidden", async () => {
    const recording = await createAudioRecorder().start();
    recording.pause();

    fakes.setHidden(true);
    fakes.setHidden(false);

    expect(recording.status).toBe("paused");
  });

  it("does not resume after a manual pause during the automatic one", async () => {
    const recording = await createAudioRecorder().start();

    fakes.setHidden(true);
    recording.pause();
    fakes.setHidden(false);

    expect(recording.status).toBe("paused");
    recording.resume();
    expect(recording.status).toBe("recording");
  });

  it("allows a manual resume during the automatic pause", async () => {
    const recording = await createAudioRecorder().start();

    fakes.setHidden(true);
    recording.resume();
    expect(recording.status).toBe("recording");
    recording.pause();
    fakes.setHidden(false);

    expect(recording.status).toBe("paused");
  });

  it("pauses at once when the recording starts in a hidden tab", async () => {
    fakes.setHidden(true);
    const recorder = createAudioRecorder();
    const seen: (string | undefined)[] = [];
    recorder.subscribe((recording) => seen.push(recording?.status));

    const recording = await recorder.start();
    expect(recording.status).toBe("paused");
    expect(fakes.recorder.state).toBe("paused");
    expect(seen).toEqual([undefined, "paused"]);

    fakes.setHidden(false);
    expect(recording.status).toBe("recording");
  });

  it("keeps recording in a hidden tab when it is off", async () => {
    const recording = await createAudioRecorder({ pauseWhenHidden: false }).start();

    fakes.setHidden(true);

    expect(recording.status).toBe("recording");
  });

  it.each(["finishing", "completed"])("ignores the tab when %s", async (status) => {
    const recording = await createAudioRecorder().start();
    fakes.setHidden(true);
    recording.stop();
    if (status === "completed") fakes.recorder.flush();

    fakes.setHidden(false);
    fakes.setHidden(true);

    expect(recording.status).toBe(status);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { measureDuration } from "../src/duration";
import { type AudioElementFakes, installAudioElement } from "./helpers/audio-element";

const BLOB_URL = "blob:fake/1";
const HTTP_URL = "https://example.com/a.webm";

let fakes: AudioElementFakes;

beforeEach(() => {
  vi.useFakeTimers();
  fakes = installAudioElement();
});

afterEach(() => {
  fakes.restore();
  vi.useRealTimers();
});

const measure = (src = BLOB_URL) => {
  const onMeasured = vi.fn();
  const stop = measureDuration(src, onMeasured);
  return { onMeasured, stop, element: fakes.element };
};

const expectStopped = () => {
  expect(fakes.element.countListeners()).toBe(0);
  expect(fakes.element.src).toBe("");
  expect(fakes.element.loadCalls).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
};

describe("measureDuration", () => {
  it("finds an infinite duration by seeking past the end of a silent element", () => {
    const { onMeasured, element } = measure();
    expect(element).toMatchObject({ src: BLOB_URL, muted: true });
    expect(element.currentTimeAssignments).toEqual([]);

    element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(element.currentTimeAssignments).toEqual([Number.MAX_SAFE_INTEGER]);
    element.setDuration(Number.POSITIVE_INFINITY);
    expect(onMeasured).not.toHaveBeenCalled();

    element.setDuration(7);
    expect(onMeasured.mock.calls).toEqual([[7]]);
    expect(element.playCalls).toBe(0);
    expectStopped();
  });

  it("reports a duration that is finite from the start once, without seeking", () => {
    const { onMeasured, element } = measure();
    element.loadMetadata(7);
    expect(onMeasured.mock.calls).toEqual([[7]]);
    expect(element.currentTimeAssignments).toEqual([]);
    expectStopped();
  });

  it("reports finite metadata without a durationchange", () => {
    const { onMeasured, element } = measure();
    element.setDurationSilently(7);
    element.dispatchEvent(new Event("loadedmetadata"));
    expect(onMeasured.mock.calls).toEqual([[7]]);
  });

  it.each([0, Number.NaN])("ignores the duration %d and keeps waiting", (duration) => {
    const { onMeasured, element } = measure();
    element.setDuration(duration);
    expect(onMeasured).not.toHaveBeenCalled();
    element.setDuration(7);
    expect(onMeasured.mock.calls).toEqual([[7]]);
  });

  it("stops itself before it reports", () => {
    const sources: string[] = [];
    measureDuration(HTTP_URL, () => {
      sources.push(fakes.element.src);
      expectStopped();
    });
    fakes.element.loadMetadata(7);
    expect(sources).toEqual([""]);
  });

  it("stops silently on an error", () => {
    const { onMeasured, element } = measure(HTTP_URL);
    element.breakDown();
    expect(onMeasured).not.toHaveBeenCalled();
    expectStopped();
  });

  it.each([BLOB_URL, HTTP_URL])("can be stopped more than once for %s", (src) => {
    const { onMeasured, stop, element } = measure(src);
    element.loadMetadata(Number.POSITIVE_INFINITY);
    stop();
    expectStopped();
    stop();
    expectStopped();
    element.setDuration(7);
    expect(onMeasured).not.toHaveBeenCalled();
  });

  it("has no time limit for a blob", () => {
    const { onMeasured, element } = measure();
    element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3_600_000);
    element.setDuration(7);
    expect(onMeasured.mock.calls).toEqual([[7]]);
  });

  it("gives up after 5000 ms for any other address", () => {
    const { onMeasured, element } = measure(HTTP_URL);
    element.loadMetadata(Number.POSITIVE_INFINITY);
    vi.advanceTimersByTime(4999);
    expect(element.src).toBe(HTTP_URL);
    vi.advanceTimersByTime(1);
    expectStopped();
    element.setDuration(7);
    expect(onMeasured).not.toHaveBeenCalled();
  });
});

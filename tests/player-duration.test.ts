import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "../src/player";
import type { AudioSource, PlayOptions } from "../src/types";
import {
  type AudioElementFakes,
  createRecording,
  flush,
  installAudioElement,
} from "./helpers/audio-element";

let fakes: AudioElementFakes;

beforeEach(() => {
  vi.useFakeTimers();
  fakes = installAudioElement();
});

afterEach(() => {
  fakes.restore();
  vi.useRealTimers();
});

const blob = new Blob(["sound"]);

const URL_A = "https://example.com/a.mp3";

const mainElement = () => fakes.elements[0]!;
const measuringElement = () => fakes.elements[1]!;

const startMeasuring = (source: AudioSource = blob, options: PlayOptions = {}) => {
  const player = createAudioPlayer();
  const promise = player.play(source, options);
  mainElement().loadMetadata(Number.POSITIVE_INFINITY);
  measuringElement().loadMetadata(Number.POSITIVE_INFINITY);
  return { player, promise, element: mainElement(), measuring: measuringElement() };
};

const expectNothingLeft = () => {
  expect(vi.getTimerCount()).toBe(0);
  expect(fakes.activeUrls.size).toBe(0);
  for (const element of fakes.elements) {
    expect(element.countListeners()).toBe(0);
    expect(element.src).toBe("");
    expect(element.readyState).toBe(0);
  }
};

describe("a known duration", () => {
  it("is used for an infinite element without measuring", async () => {
    const player = createAudioPlayer();
    const promise = player.play(blob, { duration: 4 });
    expect(fakes.element.playCalls).toBe(1);

    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    fakes.element.startSound();
    await promise;
    fakes.element.advanceTo(1);

    expect(player).toMatchObject({ status: "playing", duration: 4, progress: 0.25 });
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(fakes.elements).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);

    fakes.element.advanceTo(4.1);
    expect(player.progress).toBe(1);
  });

  it("is taken from a recording without measuring", () => {
    const player = createAudioPlayer();
    player.play(createRecording({ duration: 4 }));
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.elements).toHaveLength(1);
    expect(player.duration).toBe(4);
  });

  it("is used for loaded audio too", async () => {
    const player = createAudioPlayer({ load: () => blob });
    player.play("a", { duration: 4 });
    await flush();
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.element.playCalls).toBe(1);
    expect(fakes.elements).toHaveLength(1);
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(player.duration).toBe(4);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("ignores %d", (duration) => {
    const player = createAudioPlayer();
    player.play(blob, { duration });
    expect(player.duration).toBeNull();
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.elements).toHaveLength(2);
  });

  it("gives way to a finite duration of the element", () => {
    const player = createAudioPlayer();
    player.play(blob, { duration: 4 });
    fakes.element.loadMetadata(3.9);
    expect(player.duration).toBe(3.9);
  });
});

describe("a finite duration of the element", () => {
  it.each([
    ["a blob", blob],
    ["a URL", URL_A],
  ])("is used without measuring for %s", async (_, source) => {
    const player = createAudioPlayer();
    const promise = player.play(source);
    fakes.element.loadMetadata(8);
    fakes.element.startSound();
    await promise;

    expect(player).toMatchObject({ status: "playing", duration: 8 });
    expect(fakes.elements).toHaveLength(1);
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("an unknown infinite duration", () => {
  it("arrives while the sound is already playing, without touching its position", async () => {
    const { player, promise, element, measuring } = startMeasuring();
    const seen: unknown[] = [];
    expect(measuring.src).toBe(element.src);
    element.startSound();
    await promise;
    expect(player).toMatchObject({ status: "playing", duration: null, progress: 0 });

    element.advanceTo(2);
    player.subscribe(({ status, currentTime, duration, progress }) =>
      seen.push([status, currentTime, duration, progress]),
    );
    measuring.setDuration(8);

    expect(seen).toEqual([
      ["playing", 2, null, 0],
      ["playing", 2, 8, 0.25],
    ]);
    expect(element.currentTimeAssignments).toEqual([]);
    expect(element.playCalls).toBe(1);
    expect(measuring.playCalls).toBe(0);
    expect(measuring.countListeners()).toBe(0);
    expect(measuring.src).toBe("");
    expect(fakes.activeUrls.has(element.src)).toBe(true);
  });

  it("may arrive before the sound starts", async () => {
    const { player, promise, element, measuring } = startMeasuring();
    measuring.setDuration(7);
    expect(player).toMatchObject({ status: "loading", currentTime: 0, duration: 7 });
    element.startSound();
    await promise;
    expect(player).toMatchObject({ status: "playing", currentTime: 0, duration: 7 });
  });

  it("is measured for loaded audio from its own address", async () => {
    const player = createAudioPlayer({ load: () => blob });
    player.play("note-1");
    await flush();
    mainElement().loadMetadata(Number.POSITIVE_INFINITY);
    expect(measuringElement().src).toBe(mainElement().src);
    expect(fakes.blobs.get(measuringElement().src)).toBe(blob);
    measuringElement().loadMetadata(7);
    expect(player.duration).toBe(7);
  });

  it("keeps the loop of the sound", () => {
    const { element, measuring } = startMeasuring(blob, { loop: true });
    expect(element.loop).toBe(true);
    expect(measuring.loop).toBe(false);
    measuring.setDuration(7);
    expect(element.loop).toBe(true);
  });

  it("is measured for a blob without a time limit", async () => {
    const { player, promise, element, measuring } = startMeasuring();
    element.startSound();
    await promise;
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3_600_000);
    measuring.setDuration(7);
    expect(player).toMatchObject({ status: "playing", duration: 7 });
  });

  it("is measured for a URL up to 5000 ms and may come later from the sound itself", async () => {
    const { player, promise, element, measuring } = startMeasuring(URL_A);
    element.startSound();
    await promise;
    vi.advanceTimersByTime(4999);
    expect(measuring.src).toBe(URL_A);
    vi.advanceTimersByTime(1);
    expect(measuring.src).toBe("");
    expect(measuring.countListeners()).toBe(0);

    element.advanceTo(6);
    expect(player).toMatchObject({ status: "playing", duration: null, currentTime: 6 });
    expect(element.src).toBe(URL_A);
    expect(element.paused).toBe(false);

    vi.advanceTimersByTime(60_000);
    element.setDuration(12);
    expect(player).toMatchObject({ status: "playing", duration: 12, progress: 0.5 });
  });

  it("allows seeking while it is unknown", async () => {
    const { player, promise, element } = startMeasuring();
    element.startSound();
    await promise;
    player.seek(5);
    expect(player.currentTime).toBe(5);
    player.seek(Number.POSITIVE_INFINITY);
    expect(player.currentTime).toBe(5);
  });

  it("stops being measured before the listeners hear the duration of the sound", () => {
    const { player, element, measuring } = startMeasuring(URL_A);
    const sources: string[] = [];
    player.subscribe(({ duration }) => {
      if (duration !== null) sources.push(measuring.src);
    });
    element.setDuration(9);
    expect(sources).toEqual([""]);
    expect(vi.getTimerCount()).toBe(0);
    measuring.setDuration(7);
    expect(player.duration).toBe(9);
  });

  it("is not affected by an error of the measuring element", async () => {
    const { player, promise, element, measuring } = startMeasuring(URL_A);
    element.startSound();
    await promise;
    const listener = vi.fn();
    player.subscribe(listener);
    listener.mockClear();

    measuring.breakDown();
    expect(listener).not.toHaveBeenCalled();
    expect(player).toMatchObject({ status: "playing", error: null, duration: null });
    expect(measuring.src).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    element.setDuration(7);
    expect(player.duration).toBe(7);
  });

  it("is determined while the playback is blocked, and resume starts the sound", async () => {
    fakes.playFailure = new DOMException("blocked", "NotAllowedError");
    const player = createAudioPlayer();
    await expect(player.play(blob)).rejects.toMatchObject({ code: "PLAYBACK_BLOCKED" });
    mainElement().loadMetadata(Number.POSITIVE_INFINITY);
    measuringElement().loadMetadata(Number.POSITIVE_INFINITY);
    measuringElement().setDuration(7);
    expect(player).toMatchObject({ status: "paused", duration: 7 });
    expect(player.error?.code).toBe("PLAYBACK_BLOCKED");

    fakes.playFailure = null;
    const resumed = player.resume();
    mainElement().startSound();
    await resumed;
    expect(player).toMatchObject({ status: "playing", duration: 7, error: null });
  });
});

describe.each([
  ["a blob", blob],
  ["a URL", URL_A],
])("an abandoned measurement of %s", (_, source) => {
  it.each(["stop", "pause"] as const)("leaves nothing after %s during loading", async (method) => {
    const { player, promise, measuring } = startMeasuring(source);
    player[method]();
    expectNothingLeft();
    await expect((await promise).afterFinish()).resolves.toBe("stopped");

    measuring.setDuration(7);
    vi.advanceTimersByTime(10_000);
    expect(player).toMatchObject({ status: "idle", duration: null });
  });

  it("leaves nothing after stop during the sound", async () => {
    const { player, promise, element } = startMeasuring(source);
    element.startSound();
    await promise;
    player.stop();
    expectNothingLeft();
  });

  it("leaves nothing after the end of the sound", async () => {
    const { player, promise, element } = startMeasuring(source);
    element.startSound();
    const playback = await promise;
    element.setDurationSilently(3);
    element.reachEnd();
    expect(player.status).toBe("idle");
    expectNothingLeft();
    await expect(playback.afterFinish()).resolves.toBe("ended");
  });

  it("leaves nothing after an error of the sound", async () => {
    const { player, promise, element, measuring } = startMeasuring(source);
    element.breakDown();
    expectNothingLeft();
    await expect(promise).rejects.toMatchObject({ code: "PLAYBACK_FAILED" });
    measuring.setDuration(7);
    expect(player).toMatchObject({ status: "error", duration: null });
  });

  it("does not affect the source that replaces it", async () => {
    const { player, promise, measuring } = startMeasuring(source);
    player.play("https://example.com/b.mp3");
    expect(measuring.src).toBe("");
    expect(measuring.countListeners()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(fakes.activeUrls.size).toBe(0);
    await expect((await promise).afterFinish()).resolves.toBe("stopped");

    measuring.setDuration(7);
    expect(player).toMatchObject({ status: "loading", duration: null });

    mainElement().loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.elements).toHaveLength(3);
    fakes.element.loadMetadata(5);
    expect(player.duration).toBe(5);
  });

  it("leaves nothing when a listener stops the player on the found duration", () => {
    const { player, measuring } = startMeasuring(source);
    player.subscribe(({ duration }) => {
      if (duration === 7) player.stop();
    });
    measuring.setDuration(7);
    expect(player.status).toBe("idle");
    expectNothingLeft();
  });
});

it("stops the measurement before the object URL is revoked", () => {
  const { player, measuring } = startMeasuring();
  const sources: string[] = [];
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {
    sources.push(measuring.src);
  });
  player.stop();
  revoke.mockRestore();
  expect(sources).toEqual([""]);
});

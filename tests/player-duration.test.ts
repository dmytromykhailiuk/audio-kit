import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "../src/player";
import { type AudioElementFakes, flush, installAudioElement } from "./helpers/audio-element";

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

const startMeasuring = (options = {}) => {
  const player = createAudioPlayer();
  const promise = player.play(blob, options);
  fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
  return { player, promise, element: fakes.element };
};

describe("a known duration", () => {
  it("is used for an infinite element without seeking", async () => {
    const player = createAudioPlayer();
    const promise = player.play(blob, { duration: 4 });
    expect(fakes.element.playCalls).toBe(1);

    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    fakes.element.startSound();
    await promise;
    fakes.element.advanceTo(1);

    expect(player).toMatchObject({ status: "playing", duration: 4, progress: 0.25 });
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    fakes.element.advanceTo(4.1);
    expect(player.progress).toBe(1);
  });

  it("is used for loaded audio too", async () => {
    const player = createAudioPlayer({ load: () => blob });
    player.play("a", { duration: 4 });
    await flush();
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.element.playCalls).toBe(1);
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(player.duration).toBe(4);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("ignores %d", (duration) => {
    const player = createAudioPlayer();
    player.play(blob, { duration });
    expect(player.duration).toBeNull();
    expect(fakes.element.playCalls).toBe(0);
  });

  it("gives way to a finite duration of the element", () => {
    const player = createAudioPlayer();
    player.play(blob, { duration: 4 });
    fakes.element.loadMetadata(3.9);
    expect(player.duration).toBe(3.9);
  });
});

describe("a finite duration of the element", () => {
  it("is used without seeking", async () => {
    const player = createAudioPlayer();
    const promise = player.play(blob);
    expect(fakes.element.loadCalls).toBeGreaterThan(0);
    expect(fakes.element.playCalls).toBe(0);

    fakes.element.loadMetadata(8);
    fakes.element.startSound();
    await promise;
    expect(player).toMatchObject({ status: "playing", duration: 8 });
    expect(fakes.element.currentTimeAssignments).toEqual([]);
  });
});

describe("an unknown infinite duration", () => {
  it("is measured by seeking to the end and back", async () => {
    const { player, promise, element } = startMeasuring({ loop: true });
    const statuses = new Set<string>();
    player.subscribe(({ status, currentTime }) => statuses.add(`${status} ${currentTime}`));
    expect(element.currentTimeAssignments).toHaveLength(1);
    expect(element.currentTimeAssignments[0]).toBeGreaterThan(1e9);
    expect(element.loop).toBe(false);

    element.setDuration(Number.POSITIVE_INFINITY);
    expect(element.currentTimeAssignments).toHaveLength(1);

    element.setDuration(7);
    element.dispatchEvent(new Event("timeupdate"));
    element.dispatchEvent(new Event("ended"));
    expect(element.currentTimeAssignments.slice(1)).toEqual([0]);
    element.dispatchEvent(new Event("seeked"));
    expect(element.playCalls).toBe(0);
    expect(element.loop).toBe(false);

    element.completeSeek();
    expect(element.playCalls).toBe(1);
    expect(element.loop).toBe(true);
    element.startSound();
    await promise;

    expect(player).toMatchObject({ status: "playing", duration: 7, currentTime: 0 });
    expect([...statuses]).toEqual(["loading 0", "playing 0"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores ended and timeupdate that come before the duration", async () => {
    const { player, promise, element } = startMeasuring();
    const settled = vi.fn();
    promise.then(settled, settled);

    element.setDurationSilently(7);
    expect(element.ended).toBe(true);
    element.dispatchEvent(new Event("timeupdate"));
    element.dispatchEvent(new Event("ended"));
    await flush();
    expect(player).toMatchObject({ status: "loading", currentTime: 0 });
    expect(settled).not.toHaveBeenCalled();
    expect(element.playCalls).toBe(0);

    element.dispatchEvent(new Event("durationchange"));
    element.completeSeek();
    element.startSound();
    await promise;
    expect(player).toMatchObject({ status: "playing", duration: 7, currentTime: 0 });
  });

  it("does not loop while measuring after a looped sound", async () => {
    const player = createAudioPlayer();
    const looped = player.play(blob, { duration: 4, loop: true });
    fakes.element.startSound();
    await looped;
    expect(fakes.element.loop).toBe(true);

    player.play(blob, { loop: true });
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.element.currentTimeAssignments).toHaveLength(1);
    expect(fakes.element.loop).toBe(false);
  });

  it("stays null after the timeout and the sound plays from the beginning", async () => {
    const { player, promise, element } = startMeasuring();
    vi.advanceTimersByTime(999);
    expect(element.playCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(element.currentTimeAssignments.at(-1)).toBe(0);
    expect(element.playCalls).toBe(1);
    element.startSound();
    await promise;

    element.advanceTo(2);
    expect(player).toMatchObject({ status: "playing", duration: null, currentTime: 2 });
    expect(player.progress).toBe(0);
    player.seek(5);
    expect(player.currentTime).toBe(5);
    player.seek(Number.POSITIVE_INFINITY);
    expect(player.currentTime).toBe(5);
  });

  it("shares one timeout between both seeks", () => {
    const { player, element } = startMeasuring();
    vi.advanceTimersByTime(600);
    element.setDuration(7);
    vi.advanceTimersByTime(399);
    expect(element.playCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(element.playCalls).toBe(1);
    expect(player.duration).toBe(7);

    element.completeSeek();
    expect(element.playCalls).toBe(1);
  });

  it.each(["stop", "pause"] as const)("is abandoned on %s", async (method) => {
    const { player, promise, element } = startMeasuring();
    player[method]();

    await expect((await promise).afterFinish()).resolves.toBe("stopped");
    expect(player.status).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
    expect(fakes.activeUrls.size).toBe(0);
    vi.advanceTimersByTime(2000);
    element.setDuration(7);
    element.completeSeek();
    expect(element.playCalls).toBe(0);
    expect(player).toMatchObject({ status: "idle", duration: null });
  });

  it("is abandoned when another source replaces it while seeking back", async () => {
    const { player, promise, element } = startMeasuring();
    element.setDuration(7);
    player.play("https://example.com/b.mp3");
    await expect((await promise).afterFinish()).resolves.toBe("stopped");

    element.completeSeek();
    vi.advanceTimersByTime(2000);
    expect(element.playCalls).toBe(0);
    expect(player).toMatchObject({ status: "loading", duration: null });
  });

  it("is abandoned when a listener stops the player on the found duration", () => {
    const { player, element } = startMeasuring();
    player.subscribe(({ duration }) => {
      if (duration === 7) player.stop();
    });
    element.setDuration(7);
    vi.advanceTimersByTime(2000);
    expect(player.status).toBe("idle");
    expect(element.playCalls).toBe(0);
  });

  it("fails when the element breaks", async () => {
    const { player, promise, element } = startMeasuring();
    element.breakDown();
    await expect(promise).rejects.toMatchObject({ code: "PLAYBACK_FAILED" });
    expect(player.status).toBe("error");
    expect(vi.getTimerCount()).toBe(0);
    expect(fakes.activeUrls.size).toBe(0);
  });
});

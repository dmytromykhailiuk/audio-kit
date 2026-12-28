import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioKitError } from "../src/errors";
import { createAudioPlayer } from "../src/player";
import type { AudioPlayer, AudioSource, PlayOptions } from "../src/types";
import {
  type AudioElementFakes,
  createRecording,
  flush,
  installAudioElement,
} from "./helpers/audio-element";

const URL_A = "https://example.com/a.mp3";
const URL_B = "https://example.com/b.mp3";

let fakes: AudioElementFakes;

beforeEach(() => {
  fakes = installAudioElement();
});

afterEach(() => {
  fakes.restore();
  vi.restoreAllMocks();
});

const startPlaying = async (
  player: AudioPlayer,
  source: AudioSource = URL_A,
  options: PlayOptions = {},
) => {
  const promise = player.play(source, { duration: 10, ...options });
  fakes.element.loadMetadata(options.duration ?? 10);
  fakes.element.startSound();
  return promise;
};

const snapshot = ({ status, id, currentTime, duration, progress, error }: AudioPlayer) => ({
  status,
  id,
  currentTime,
  duration,
  progress,
  error,
});

const IDLE = {
  status: "idle",
  id: null,
  currentTime: 0,
  duration: null,
  progress: 0,
  error: null,
};

const notAllowed = () => new DOMException("blocked", "NotAllowedError");

describe("sources", () => {
  it("plays a completed recording from its file with its id and duration", async () => {
    const player = createAudioPlayer();
    const recording = createRecording();

    const promise = player.play(recording);
    expect(fakes.blobs.get(fakes.element.src)).toBe(recording.file);
    expect(player).toMatchObject({ status: "loading", id: "rec-1", duration: 4 });

    fakes.element.startSound();
    expect((await promise).id).toBe("rec-1");
    expect(player.status).toBe("playing");
  });

  it("plays a blob, with an id only when it is given", async () => {
    const player = createAudioPlayer();
    const blob = new Blob(["sound"]);

    const anonymous = await startPlaying(player, blob);
    expect(fakes.blobs.get(fakes.element.src)).toBe(blob);
    expect(anonymous.id).toBeNull();
    expect(player.id).toBeNull();

    const named = await startPlaying(player, blob, { id: "blob-1" });
    expect(named.id).toBe("blob-1");
    expect(player.id).toBe("blob-1");
  });

  it("plays a string as a URL when there is no load", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player, URL_A);

    expect(fakes.element.src).toBe(URL_A);
    expect(playback.id).toBe(URL_A);
  });

  it("prefers the id from the options", async () => {
    const player = createAudioPlayer();
    await startPlaying(player, createRecording(), { id: "custom" });
    expect(player.id).toBe("custom");
  });

  it.each(["recording", "paused", "finishing", "cancelled", "failed"] as const)(
    "rejects a recording in the status %s with INVALID_STATE",
    async (status) => {
      const player = createAudioPlayer();
      const recording = createRecording({ status, completed: false, file: null });

      await expect(player.play(recording)).rejects.toMatchObject({ code: "INVALID_STATE" });
      expect(player).toMatchObject({ status: "error", id: "rec-1" });
      expect(player.error?.code).toBe("INVALID_STATE");
    },
  );

  it("replaces the current sound even when the new source is refused", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player, new Blob(["sound"]));

    await expect(player.play(createRecording({ completed: false }))).rejects.toBeInstanceOf(
      AudioKitError,
    );

    await expect(playback.afterFinish()).resolves.toBe("stopped");
    expect(fakes.activeUrls.size).toBe(0);
  });

  it("rejects with UNSUPPORTED without Audio", async () => {
    const player = createAudioPlayer();
    vi.stubGlobal("Audio", undefined);
    try {
      await expect(player.play(URL_A)).rejects.toMatchObject({ code: "UNSUPPORTED" });
      expect(player.error?.code).toBe("UNSUPPORTED");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the audio element", () => {
  it("is created on the first play and reused for every source", async () => {
    const player = createAudioPlayer();
    player.subscribe(() => {});
    player.stop();
    expect(fakes.elements).toHaveLength(0);

    await startPlaying(player, URL_A);
    await startPlaying(player, new Blob(["sound"]));
    player.stop();
    await startPlaying(player, URL_B);

    expect(fakes.elements).toHaveLength(1);
  });

  it("is played synchronously exactly once, with and without a known duration", () => {
    const sources: [AudioSource, PlayOptions][] = [
      [createRecording(), {}],
      [new Blob(["sound"]), { duration: 3 }],
      [URL_A, { duration: 3 }],
      [createRecording({ duration: 0 }), {}],
      [new Blob(["sound"]), {}],
      [URL_A, {}],
    ];
    for (const [source, options] of sources) {
      createAudioPlayer().play(source, options);
      expect(fakes.element.playCalls).toBe(1);
      expect(fakes.element.paused).toBe(false);
    }
  });

  it("keeps no listeners and no source after the end and after stop", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    expect(fakes.element.countListeners()).toBeGreaterThan(0);
    fakes.element.reachEnd();
    expect(fakes.element.countListeners()).toBe(0);
    expect(fakes.element.src).toBe("");
    expect(fakes.element.readyState).toBe(0);

    await startPlaying(player);
    player.stop();
    expect(fakes.element.countListeners()).toBe(0);
    expect(fakes.element.src).toBe("");
    expect(fakes.element.readyState).toBe(0);
    expect(fakes.element.paused).toBe(true);
  });
});

describe("play", () => {
  it("resolves only when the sound has started", async () => {
    const player = createAudioPlayer();
    const resolved = vi.fn();
    player.play(URL_A, { duration: 3 }).then(resolved);
    await flush();
    expect(resolved).not.toHaveBeenCalled();
    expect(player.status).toBe("loading");

    fakes.element.startSound();
    await flush();
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(player.status).toBe("playing");
  });

  it("starts the same source again from the beginning", async () => {
    const player = createAudioPlayer();
    const first = await startPlaying(player);
    fakes.element.advanceTo(6);

    const second = player.play(URL_A, { duration: 10 });
    expect(player).toMatchObject({ status: "loading", currentTime: 0, progress: 0 });
    expect(fakes.element.currentTime).toBe(0);
    await expect(first.afterFinish()).resolves.toBe("stopped");

    fakes.element.startSound();
    await second;
    expect(player.status).toBe("playing");
  });

  it("settles a replaced play that has not started yet", async () => {
    const player = createAudioPlayer();
    const first = player.play(URL_A, { duration: 3 });
    const second = player.play(URL_B, { duration: 5 });

    await expect((await first).afterFinish()).resolves.toBe("stopped");
    expect(player).toMatchObject({ status: "loading", id: URL_B, duration: 5, error: null });

    fakes.element.startSound();
    await second;
    expect(player).toMatchObject({ status: "playing", id: URL_B });
  });

  it("loops only when asked to, for each play separately", async () => {
    const player = createAudioPlayer();
    await startPlaying(player, URL_A, { loop: true });
    expect(fakes.element.loop).toBe(true);
    await startPlaying(player, URL_B);
    expect(fakes.element.loop).toBe(false);
  });
});

describe("pause and resume", () => {
  it("pauses and continues from the same position", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    fakes.element.advanceTo(3);
    fakes.element.currentTime = 3.2;

    player.pause();
    expect(player).toMatchObject({ status: "paused", currentTime: 3.2 });
    expect(fakes.element.paused).toBe(true);

    const resumed = player.resume();
    fakes.element.startSound();
    await resumed;
    expect(player).toMatchObject({ status: "playing", currentTime: 3.2 });
    expect(fakes.element.paused).toBe(false);
  });

  it("survives quick pause, resume and pause without an error", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);

    player.pause();
    const first = player.resume();
    player.pause();
    await first;
    await flush();
    expect(player).toMatchObject({ status: "paused", error: null });

    player.resume();
    player.pause();
    player.resume();
    await flush();
    fakes.element.startSound();
    await flush();
    expect(player).toMatchObject({ status: "playing", error: null });
  });

  it("follows a pause and a play made by the system", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);

    fakes.element.pause();
    await flush();
    expect(player.status).toBe("paused");

    fakes.element.play();
    await flush();
    expect(player.status).toBe("playing");
  });

  it("does not wait forever when the system pauses before the sound starts", async () => {
    const player = createAudioPlayer();
    const promise = player.play(URL_A, { duration: 3 });
    fakes.element.pause();

    await promise;
    expect(player).toMatchObject({ status: "paused", error: null });
  });

  it("ignores the pause that comes before the end", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    const statuses: string[] = [];
    player.subscribe(({ status }) => statuses.push(status));

    fakes.element.reachEnd();

    expect(statuses).not.toContain("paused");
    expect(player.status).toBe("idle");
  });

  it("does nothing in the other statuses", async () => {
    const player = createAudioPlayer();
    const listener = vi.fn();
    player.subscribe(listener);
    listener.mockClear();

    player.pause();
    await player.resume();
    player.seek(3);
    player.stop();
    expect(listener).not.toHaveBeenCalled();

    await startPlaying(player);
    const { playCalls } = fakes.element;
    await player.resume();
    expect(fakes.element.playCalls).toBe(playCalls);
  });

  it("does not resume a sound that is still loading", () => {
    const player = createAudioPlayer();
    player.play(URL_A);
    player.resume();
    expect(fakes.element.playCalls).toBe(1);
    expect(player.status).toBe("loading");
  });
});

describe("seek", () => {
  it.each([
    [-5, 0],
    [0, 0],
    [4, 4],
    [10, 10],
    [25, 10],
    [Number.POSITIVE_INFINITY, 10],
  ])("moves %d to %d", async (requested, expected) => {
    const player = createAudioPlayer();
    await startPlaying(player);
    fakes.element.advanceTo(2);

    player.seek(requested);

    expect(fakes.element.currentTimeAssignments.at(-1)).toBe(expected);
    expect(player.currentTime).toBe(expected);
    expect(player.progress).toBe(expected / 10);
  });

  it("ignores NaN", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    fakes.element.advanceTo(2);
    player.seek(Number.NaN);
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(player.currentTime).toBe(2);
  });

  it("does nothing while loading", () => {
    const player = createAudioPlayer();
    player.play(URL_A);
    player.seek(2);
    expect(fakes.element.currentTimeAssignments).toEqual([]);
    expect(player.currentTime).toBe(0);
  });

  it("keeps a paused sound when it is dragged to the end", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    player.pause();

    player.seek(10);
    fakes.element.dispatchEvent(new Event("ended"));

    expect(player).toMatchObject({ status: "paused", currentTime: 10, progress: 1 });
    player.seek(4);
    expect(player.currentTime).toBe(4);
  });
});

describe("toggle", () => {
  it("plays, pauses and resumes the same id", async () => {
    const player = createAudioPlayer();
    const started = player.toggle(URL_A, { duration: 10 });
    expect(player.status).toBe("loading");
    fakes.element.startSound();
    await started;
    expect(player.status).toBe("playing");

    await player.toggle(URL_A);
    expect(player.status).toBe("paused");

    const resumed = player.toggle(URL_A);
    fakes.element.startSound();
    await resumed;
    expect(player.status).toBe("playing");
    expect(fakes.element.playCalls).toBe(2);
  });

  it("stops the same source while it is loading", async () => {
    const player = createAudioPlayer();
    const playing = player.play(URL_A);
    await player.toggle(URL_A);
    expect(snapshot(player)).toEqual(IDLE);
    await expect((await playing).afterFinish()).resolves.toBe("stopped");
  });

  it("replaces another source", async () => {
    const player = createAudioPlayer();
    const first = await startPlaying(player, URL_A);
    player.toggle(URL_B, { duration: 2 });
    expect(player).toMatchObject({ status: "loading", id: URL_B });
    await expect(first.afterFinish()).resolves.toBe("stopped");
  });

  it("compares blobs without an id by reference", async () => {
    const player = createAudioPlayer();
    const blob = new Blob(["same"]);
    await startPlaying(player, blob);
    await player.toggle(blob);
    expect(player.status).toBe("paused");

    player.toggle(new Blob(["same"]), { duration: 3 });
    expect(player.status).toBe("loading");
  });

  it("matches different sources with the same id", async () => {
    const player = createAudioPlayer();
    await startPlaying(player, createRecording());
    await player.toggle(new Blob(["other"]), { id: "rec-1" });
    expect(player.status).toBe("paused");
  });

  it("plays again after the end and after an error", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    fakes.element.reachEnd();
    player.toggle(URL_A, { duration: 10 });
    expect(player.status).toBe("loading");

    fakes.element.breakDown();
    expect(player.status).toBe("error");
    player.toggle(URL_A, { duration: 10 });
    expect(player).toMatchObject({ status: "loading", error: null });
  });
});

describe("finish", () => {
  it("becomes idle and resolves with ended", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player, createRecording());
    fakes.element.reachEnd();

    expect(snapshot(player)).toEqual(IDLE);
    await expect(playback.afterFinish()).resolves.toBe("ended");
    await expect(playback.afterFinish()).resolves.toBe("ended");
  });

  it("becomes idle and resolves with stopped, also when paused", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player, createRecording());
    player.pause();
    player.stop();

    expect(snapshot(player)).toEqual(IDLE);
    await expect(playback.afterFinish()).resolves.toBe("stopped");
  });

  it("notifies before afterFinish resolves", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player);
    const order: string[] = [];
    playback.afterFinish().then(() => order.push("afterFinish"));
    player.subscribe(({ status }) => order.push(status));

    player.stop();
    await flush();
    expect(order).toEqual(["playing", "idle", "afterFinish"]);
  });

  it("revokes every object URL after the end, stop, a replacement and an error", async () => {
    const player = createAudioPlayer();
    await startPlaying(player, new Blob(["1"]));
    expect(fakes.activeUrls.size).toBe(1);
    fakes.element.reachEnd();
    expect(fakes.activeUrls.size).toBe(0);

    await startPlaying(player, new Blob(["2"]));
    player.stop();
    expect(fakes.activeUrls.size).toBe(0);

    await startPlaying(player, new Blob(["3"]));
    const replaced = fakes.element.src;
    await startPlaying(player, new Blob(["4"]));
    expect(fakes.activeUrls.has(replaced)).toBe(false);
    expect([...fakes.activeUrls]).toEqual([fakes.element.src]);

    fakes.element.breakDown();
    expect(fakes.activeUrls.size).toBe(0);
    expect(fakes.blobs.size).toBe(4);
  });
});

describe("errors", () => {
  it("rejects a play that the element cannot start", async () => {
    const player = createAudioPlayer();
    const promise = player.play(URL_A, { duration: 3 });
    fakes.element.breakDown();

    const error = await promise.catch((reason) => reason);
    expect(error).toBeInstanceOf(AudioKitError);
    expect(error.code).toBe("PLAYBACK_FAILED");
    expect(snapshot(player)).toEqual({ ...IDLE, status: "error", id: URL_A, error });
  });

  it("rejects when only the promise of the element fails", async () => {
    const player = createAudioPlayer();
    const cause = new DOMException("no", "NotSupportedError");
    fakes.playFailure = cause;

    await expect(player.play(URL_A, { duration: 3 })).rejects.toMatchObject({
      code: "PLAYBACK_FAILED",
      cause,
    });
    expect(player.status).toBe("error");
  });

  it("rejects a play when the object URL cannot be created", async () => {
    const player = createAudioPlayer();
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      throw new TypeError("not a blob");
    });
    await expect(player.play(new Blob(["x"]))).rejects.toMatchObject({ code: "PLAYBACK_FAILED" });
  });

  it("rejects afterFinish when the sound breaks in the middle", async () => {
    const player = createAudioPlayer();
    const playback = await startPlaying(player);
    fakes.element.breakDown();

    expect(player).toMatchObject({ status: "error", id: URL_A });
    await expect(playback.afterFinish()).rejects.toBe(player.error);
    expect(player.error?.code).toBe("PLAYBACK_FAILED");
  });

  it("rejects a pending resume with the error of the player", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    player.pause();
    const resumed = player.resume();
    fakes.element.breakDown();
    await expect(resumed).rejects.toBe(player.error);
    expect(player.error?.code).toBe("PLAYBACK_FAILED");
  });

  it("clears the error on stop and on the next play", async () => {
    const player = createAudioPlayer();
    player.play(URL_A);
    fakes.element.breakDown();
    player.pause();
    await player.resume();
    expect(player.status).toBe("error");
    player.stop();
    expect(snapshot(player)).toEqual(IDLE);

    player.play(URL_A);
    fakes.element.breakDown();
    player.play(URL_B);
    expect(player).toMatchObject({ status: "loading", error: null });
  });

  it("stays paused when blocked, so resume can start it", async () => {
    const player = createAudioPlayer();
    const recording = createRecording();
    fakes.playFailure = notAllowed();

    const error = await player.play(recording).catch((reason) => reason);
    expect(error.code).toBe("PLAYBACK_BLOCKED");
    expect(player).toMatchObject({ status: "paused", id: "rec-1", error });
    expect(fakes.activeUrls.size).toBe(1);

    await expect(player.resume()).rejects.toMatchObject({ code: "PLAYBACK_BLOCKED" });
    expect(player.status).toBe("paused");
    expect(player.error?.code).toBe("PLAYBACK_BLOCKED");

    fakes.playFailure = null;
    const resumed = player.resume();
    fakes.element.loadMetadata(4);
    fakes.element.startSound();
    await resumed;
    expect(player).toMatchObject({ status: "playing", error: null });
    fakes.element.reachEnd();
    expect(player.status).toBe("idle");
  });

  it("never reports AbortError", async () => {
    const player = createAudioPlayer();
    const playing = player.play(URL_A, { duration: 3 });
    player.stop();
    await playing;
    await flush();
    expect(snapshot(player)).toEqual(IDLE);
  });
});

describe("stale element events", () => {
  it("do not affect the next source", async () => {
    const player = createAudioPlayer();
    await startPlaying(player, URL_A);
    const listener = vi.fn();

    const second = player.play(URL_B, { duration: 5 });
    player.subscribe(listener);
    listener.mockClear();
    const stale = ["pause", "play", "ended", "error", "timeupdate", "seeked", "durationchange"];
    for (const type of [...stale, "loadedmetadata"]) {
      fakes.element.dispatchEvent(new Event(type));
    }
    expect(listener).not.toHaveBeenCalled();

    fakes.element.startSound();
    await second;
    listener.mockClear();
    for (const type of ["pause", "ended", "error"]) fakes.element.dispatchEvent(new Event(type));
    expect(listener).not.toHaveBeenCalled();
    expect(player).toMatchObject({ status: "playing", id: URL_B, duration: 5 });
  });

  it("do not measure a source whose metadata is not loaded", () => {
    const player = createAudioPlayer();
    player.play(URL_A);
    player.play(URL_B);
    fakes.element.dispatchEvent(new Event("loadedmetadata"));
    expect(fakes.elements).toHaveLength(1);
    fakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    expect(fakes.elements).toHaveLength(2);
  });
});

describe("subscribe", () => {
  it("calls the listener immediately and on every change with the player", async () => {
    const player = createAudioPlayer();
    const seen: unknown[] = [];
    const received = new Set<AudioPlayer>();
    const unsubscribe = player.subscribe((value) => {
      received.add(value);
      seen.push([value.status, value.currentTime, value.progress]);
    });

    await startPlaying(player);
    fakes.element.advanceTo(5);
    player.seek(8);
    player.pause();
    player.stop();
    unsubscribe();
    player.play(URL_B);

    expect(seen).toEqual([
      ["idle", 0, 0],
      ["loading", 0, 0],
      ["playing", 0, 0],
      ["playing", 5, 0.5],
      ["playing", 8, 0.8],
      ["paused", 8, 0.8],
      ["idle", 0, 0],
    ]);
    expect([...received]).toEqual([player]);
  });

  it("keeps every getter stable between notifications", async () => {
    const player = createAudioPlayer();
    await startPlaying(player);
    let last = snapshot(player);
    player.subscribe((value) => {
      last = snapshot(value);
    });

    const element = fakes.element;
    element.currentTime = 7;
    expect(snapshot(player)).toEqual(last);
    expect(player.currentTime).toBe(0);
    element.pause();
    expect(snapshot(player)).toEqual(last);
    await flush();
    expect(player).toMatchObject({ status: "paused", currentTime: 7, progress: 0.7 });
    expect(snapshot(player)).toEqual(last);
  });

  it.each(["loading", "playing"] as const)(
    "allows replacing the source from a listener on %s",
    async (trigger) => {
      const player = createAudioPlayer();
      let replacement: Promise<unknown> | undefined;
      player.subscribe(({ status, id }) => {
        if (status === trigger && id === URL_A && !replacement) {
          replacement = player.play(URL_B, { duration: 5 });
        }
      });

      const first = player.play(URL_A, { duration: 3 });
      fakes.element.startSound();
      await expect((await first).afterFinish()).resolves.toBe("stopped");
      await flush();
      fakes.element.startSound();
      await replacement;

      expect(fakes.element.src).toBe(URL_B);
      expect(player).toMatchObject({ status: "playing", id: URL_B, duration: 5 });
    },
  );

  it("allows playing the next source from the idle notification", async () => {
    const player = createAudioPlayer();
    const first = await startPlaying(player, URL_A);
    let armed = true;
    player.subscribe(({ status }) => {
      if (status !== "idle" || !armed) return;
      armed = false;
      player.play(new Blob(["next"]), { id: "next", duration: 2 });
    });

    fakes.element.reachEnd();

    await expect(first.afterFinish()).resolves.toBe("ended");
    fakes.element.startSound();
    await flush();
    expect(player).toMatchObject({ status: "playing", id: "next" });
    expect(fakes.activeUrls.size).toBe(1);
  });
});

describe("methods", () => {
  it("work when destructured", async () => {
    const player = createAudioPlayer();
    const { play, toggle, pause, resume, seek, stop, subscribe } = player;
    const listener = vi.fn();
    subscribe(listener);

    const promise = play(URL_A, { duration: 10 });
    fakes.element.startSound();
    const { afterFinish } = await promise;
    seek(4);
    pause();
    expect(player).toMatchObject({ status: "paused", currentTime: 4 });
    const resumed = resume();
    fakes.element.startSound();
    await resumed;
    await toggle(URL_A);
    expect(player.status).toBe("paused");
    stop();

    await expect(afterFinish()).resolves.toBe("stopped");
    expect(listener).toHaveBeenLastCalledWith(player);
  });
});

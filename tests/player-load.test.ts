import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioPlayer } from "../src/player";
import type { LoadedAudio } from "../src/types";
import {
  type AudioElementFakes,
  createRecording,
  flush,
  installAudioElement,
} from "./helpers/audio-element";

let fakes: AudioElementFakes;

beforeEach(() => {
  fakes = installAudioElement();
});

afterEach(() => {
  fakes.restore();
});

const createPendingLoad = () => {
  const requests = new Map<
    string,
    { resolve(value: LoadedAudio): void; reject(error: unknown): void }
  >();
  const load = vi.fn(
    (id: string) =>
      new Promise<LoadedAudio>((resolve, reject) => {
        requests.set(id, { resolve, reject });
      }),
  );
  return { load, request: (id: string) => requests.get(id)! };
};

describe("load", () => {
  it("plays the blob it returns", async () => {
    const blob = new Blob(["sound"]);
    const load = vi.fn(async () => blob);
    const player = createAudioPlayer({ load });

    const promise = player.play("note-1");
    expect(player).toMatchObject({ status: "loading", id: "note-1" });
    await flush();
    expect(fakes.blobs.get(fakes.element.src)).toBe(blob);
    fakes.element.loadMetadata(6);
    fakes.element.startSound();

    expect((await promise).id).toBe("note-1");
    expect(player).toMatchObject({ status: "playing", id: "note-1", duration: 6 });
    expect(load.mock.calls).toEqual([["note-1"]]);
  });

  it("plays the URL it returns, also synchronously", async () => {
    const player = createAudioPlayer({ load: (id) => `https://example.com/${id}` });
    const promise = player.play("note-1", { id: "custom" });
    await flush();
    expect(fakes.element.src).toBe("https://example.com/note-1");
    fakes.element.loadMetadata(6);
    fakes.element.startSound();
    await promise;
    expect(player.id).toBe("custom");
    expect(fakes.blobs.size).toBe(0);
  });

  it("is not used for blobs", () => {
    const load = vi.fn(() => null);
    createAudioPlayer({ load }).play(new Blob(["sound"]));
    expect(load).not.toHaveBeenCalled();
  });

  it.each([
    ["a URL", () => "https://example.com/a", {}],
    ["a blob", () => new Blob(["a"]), {}],
    ["a URL with a known duration", () => "https://example.com/a", { duration: 5 }],
  ])(
    "calls load() of the element synchronously and play() once %s arrives",
    async (_, create, options) => {
      const { load, request } = createPendingLoad();
      const player = createAudioPlayer({ load });
      player.play("a", options);
      expect(fakes.element.loadCalls).toBe(1);
      await flush();
      expect(fakes.element.playCalls).toBe(0);

      request("a").resolve(create());
      await flush();
      expect(fakes.element.readyState).toBe(0);
      expect(fakes.element.playCalls).toBe(1);
      fakes.element.loadMetadata(5);
      expect(fakes.element.playCalls).toBe(1);
    },
  );

  it.each([[null], [undefined], [""]])("rejects %j with LOAD_FAILED", async (value) => {
    const player = createAudioPlayer({ load: () => value });
    await expect(player.play("missing")).rejects.toMatchObject({ code: "LOAD_FAILED" });
    expect(player).toMatchObject({ status: "error", id: "missing" });
    expect(player.error?.code).toBe("LOAD_FAILED");
  });

  it.each([
    [
      "throws",
      (error: Error) => () => {
        throw error;
      },
    ],
    ["rejects", (error: Error) => () => Promise.reject(error)],
  ])("rejects with LOAD_FAILED and the cause when it %s", async (_, create) => {
    const cause = new Error("offline");
    const player = createAudioPlayer({ load: create(cause) });
    await expect(player.play("a")).rejects.toMatchObject({ code: "LOAD_FAILED", cause });
    expect(player).toMatchObject({ status: "error", id: "a" });
  });

  it("rejects toggle with the error of the player", async () => {
    const player = createAudioPlayer({ load: () => null });
    const error = await player.toggle("a").catch((reason) => reason);
    expect(error).toMatchObject({ code: "LOAD_FAILED" });
    expect(player.error).toBe(error);
  });

  it("does not cause unhandledrejection when nobody handles the promises", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const player = createAudioPlayer({ load: () => Promise.reject(new Error("offline")) });
      player.toggle("a");
      await flush();
      expect(player.error?.code).toBe("LOAD_FAILED");
      player.play("b");
      await flush();
      expect(player).toMatchObject({ status: "error", id: "b" });

      player.play(createRecording({ status: "recording", completed: false, file: null }));
      await flush();
      expect(player.error?.code).toBe("INVALID_STATE");

      fakes.playFailure = new DOMException("blocked", "NotAllowedError");
      player.play(new Blob(["sound"]), { duration: 2 });
      await flush();
      player.resume();
      await flush();
      expect(player.error?.code).toBe("PLAYBACK_BLOCKED");

      fakes.playFailure = null;
      const promise = player.play(new Blob(["sound"]), { duration: 2 });
      fakes.element.startSound();
      (await promise).afterFinish();
      fakes.element.breakDown();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(player.error?.code).toBe("PLAYBACK_FAILED");
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("a stale load", () => {
  it("is ignored after another play, in any order of results", async () => {
    const { load, request } = createPendingLoad();
    const player = createAudioPlayer({ load });
    const first = player.play("a");
    const second = player.play("b");

    await expect((await first).afterFinish()).resolves.toBe("stopped");
    const blob = new Blob(["b"]);
    request("b").resolve(blob);
    await flush();
    request("a").resolve(new Blob(["a"]));
    await flush();

    expect([...fakes.blobs.values()]).toEqual([blob]);
    expect(fakes.blobs.get(fakes.element.src)).toBe(blob);
    fakes.element.loadMetadata(2);
    fakes.element.startSound();
    expect((await second).id).toBe("b");
    expect(player).toMatchObject({ status: "playing", id: "b", duration: 2 });
  });

  it("does not turn its failure into an error of the player", async () => {
    const { load, request } = createPendingLoad();
    const player = createAudioPlayer({ load });
    player.play("a");
    player.play("b");
    request("a").reject(new Error("offline"));
    await flush();
    expect(player).toMatchObject({ status: "loading", id: "b", error: null });
  });

  it.each(["stop", "pause"] as const)("is ignored after %s", async (method) => {
    const { load, request } = createPendingLoad();
    const player = createAudioPlayer({ load });
    const promise = player.play("a");
    player[method]();

    expect(player).toMatchObject({ status: "idle", id: null });
    await expect((await promise).afterFinish()).resolves.toBe("stopped");

    request("a").resolve(new Blob(["a"]));
    await flush();
    expect(player.status).toBe("idle");
    expect(fakes.blobs.size).toBe(0);
    expect(fakes.element.src).toBe("");
  });

  it("is not requested when a listener stops the player first", () => {
    const load = vi.fn(() => null);
    const player = createAudioPlayer({ load });
    player.subscribe(({ status }) => {
      if (status === "loading") player.stop();
    });
    player.play("a");
    expect(load).not.toHaveBeenCalled();
    expect(player.status).toBe("idle");
  });

  it("is ignored when load itself stops the player", async () => {
    const player = createAudioPlayer({
      load: () => {
        player.stop();
        return new Blob(["a"]);
      },
    });
    await expect((await player.play("a")).afterFinish()).resolves.toBe("stopped");
    expect(player.status).toBe("idle");
    expect(fakes.blobs.size).toBe(0);
  });
});

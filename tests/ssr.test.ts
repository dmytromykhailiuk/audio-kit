// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

const unsupported = { name: "AudioKitError", code: "UNSUPPORTED" };

describe.each([
  ["with the navigator of the runtime", () => {}],
  ["without a navigator", () => vi.stubGlobal("navigator", undefined)],
])("server side rendering %s", (_, prepare) => {
  const load = async () => {
    prepare();
    vi.resetModules();
    return import("../src/index");
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("has no browser globals", () => {
    expect(typeof window).toBe("undefined");
    expect(typeof document).toBe("undefined");
  });

  it("imports and creates a recorder and a player", async () => {
    const { createAudioPlayer, createAudioRecorder } = await load();

    const recorder = createAudioRecorder({ maxDuration: 10 });
    const player = createAudioPlayer({ load: () => null });

    expect(recorder.recording).toBeNull();
    expect(player.status).toBe("idle");
  });

  it("lets both objects be subscribed to and stopped", async () => {
    const { createAudioPlayer, createAudioRecorder } = await load();
    const recorder = createAudioRecorder();
    const player = createAudioPlayer();
    const onRecording = vi.fn();
    const onPlayer = vi.fn();

    recorder.subscribe(onRecording)();
    player.subscribe(onPlayer)();
    player.stop();

    expect(onRecording).toHaveBeenCalledWith(null);
    expect(onPlayer).toHaveBeenCalledWith(player);
    await expect(recorder.stop()).resolves.toBeNull();
  });

  it("reports that recording is not supported", async () => {
    const { isRecordingSupported } = await load();

    expect(isRecordingSupported()).toBe(false);
  });

  it("rejects start() with UNSUPPORTED", async () => {
    const { createAudioRecorder } = await load();

    await expect(createAudioRecorder().start()).rejects.toMatchObject(unsupported);
  });

  it("rejects play() with UNSUPPORTED", async () => {
    const { createAudioPlayer } = await load();

    await expect(createAudioPlayer().play("note.webm")).rejects.toMatchObject(unsupported);
    await expect(createAudioPlayer().play(new Blob(["audio"]))).rejects.toMatchObject(unsupported);
  });

  it("rejects toWav() with UNSUPPORTED", async () => {
    const { toWav } = await load();

    await expect(toWav(new Blob(["audio"]))).rejects.toMatchObject(unsupported);
  });
});

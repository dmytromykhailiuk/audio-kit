import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AudioPlayer,
  type AudioRecorder,
  type Playback,
  createAudioPlayer,
  createAudioRecorder,
  toWav,
} from "../src/index";
import { type AudioElementFakes, flush, installAudioElement } from "./helpers/audio-element";
import { type RecordingFakes, installRecordingFakes, useFakeClock } from "./helpers/recording";

const originalArrayBuffer = Object.getOwnPropertyDescriptor(Blob.prototype, "arrayBuffer");

const readBytes = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

beforeAll(() => {
  Object.defineProperty(Blob.prototype, "arrayBuffer", {
    configurable: true,
    writable: true,
    value(this: Blob) {
      return readBytes(this);
    },
  });
});

afterAll(() => {
  if (originalArrayBuffer) {
    Object.defineProperty(Blob.prototype, "arrayBuffer", originalArrayBuffer);
  } else {
    Reflect.deleteProperty(Blob.prototype, "arrayBuffer");
  }
});

let decoded: string[];
let recordingFakes: RecordingFakes;
let audioFakes: AudioElementFakes;
let recorder: AudioRecorder;
let player: AudioPlayer;

class FakeOfflineAudioContext {
  constructor(
    _numberOfChannels: number,
    _length: number,
    private readonly sampleRate: number,
  ) {}

  async decodeAudioData(data: ArrayBuffer) {
    decoded.push(String.fromCharCode(...new Uint8Array(data)));
    return {
      sampleRate: this.sampleRate,
      numberOfChannels: 1,
      getChannelData: () => Float32Array.from([0, 0.5, -0.5]),
    };
  }
}

beforeEach(() => {
  useFakeClock();
  recordingFakes = installRecordingFakes();
  audioFakes = installAudioElement();
  decoded = [];
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
  recorder = createAudioRecorder();
  player = createAudioPlayer();
});

afterEach(() => {
  recorder.recording?.cancel();
  player.stop();
  audioFakes.restore();
  recordingFakes.restore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("recording to player and WAV", () => {
  it("plays the file of a recording from the first completed notification", async () => {
    const recording = await recorder.start();
    let started: Promise<Playback> | undefined;
    recording.subscribe(({ completed }) => {
      if (completed && !started) started = player.play(recording);
    });
    vi.advanceTimersByTime(2020);

    await recording.stop();

    expect(started).toBeDefined();
    expect(recording.file).toBeInstanceOf(File);
    expect(audioFakes.blobs.size).toBe(1);
    expect(audioFakes.blobs.get(audioFakes.element.src)).toBe(recording.file);
    expect(player.id).toBe(recording.id);
    audioFakes.element.startSound();
    const playback = await started!;
    expect(playback.id).toBe(recording.id);
    expect(player.status).toBe("playing");
    expect(player.duration).toBeCloseTo(2.02, 5);
  });

  it("takes the duration without pauses from the recording instead of seeking", async () => {
    const recording = await recorder.start();
    vi.advanceTimersByTime(2000);
    recording.pause();
    vi.advanceTimersByTime(5000);
    recording.resume();
    vi.advanceTimersByTime(1000);
    await recording.stop();
    expect(recording.duration).toBe(3);

    const started = player.play(recording);
    expect(audioFakes.element.playCalls).toBe(1);
    audioFakes.element.loadMetadata(Number.POSITIVE_INFINITY);
    audioFakes.element.startSound();
    await started;
    await flush();
    vi.advanceTimersByTime(1500);

    expect(player.duration).toBe(3);
    expect(audioFakes.element.currentTimeAssignments).toEqual([]);
    audioFakes.element.advanceTo(1.5);
    expect(player.progress).toBe(0.5);
  });

  it("converts exactly the bytes the MediaRecorder produced to WAV", async () => {
    recordingFakes.finalData = "last-chunk";
    const recording = await recorder.start();
    recordingFakes.recorder.emitData("first-chunk;");
    vi.advanceTimersByTime(1000);
    await recording.stop();

    const wav = await toWav(recording);

    expect(decoded).toEqual(["first-chunk;last-chunk"]);
    expect(wav.type).toBe("audio/wav");
  });

  it("refuses a recording that is still recording or finishing", async () => {
    recordingFakes.stopMode = "manual";
    const recording = await recorder.start();
    const expectRefusal = async () => {
      await expect(player.play(recording)).rejects.toMatchObject({ code: "INVALID_STATE" });
      await expect(toWav(recording)).rejects.toMatchObject({ code: "INVALID_STATE" });
    };
    vi.advanceTimersByTime(1000);

    expect(recording.status).toBe("recording");
    await expectRefusal();

    const stopped = recording.stop();
    expect(recording.status).toBe("finishing");
    await expectRefusal();

    expect(audioFakes.blobs.size).toBe(0);
    expect(decoded).toEqual([]);
    recordingFakes.recorder.flush();
    await expect(stopped).resolves.toBe(recording.file);
    expect(recording.status).toBe("completed");
  });
});

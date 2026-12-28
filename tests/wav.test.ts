import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioKitError, type AudioKitErrorCode } from "../src/errors";
import type { Recording, RecordingStatus } from "../src/types";
import { toWav } from "../src/wav";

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

let channels: number[][];
let contexts: number[][];
let decoded: number[][];
let constructorError: Error | null;
let decodeError: Error | null;

class FakeOfflineAudioContext {
  private readonly sampleRate: number;

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    if (constructorError) throw constructorError;
    this.sampleRate = sampleRate;
    contexts.push([numberOfChannels, length, sampleRate]);
  }

  async decodeAudioData(data: ArrayBuffer) {
    decoded.push([...new Uint8Array(data)]);
    if (decodeError) throw decodeError;
    const samples = channels.map((channel) => Float32Array.from(channel));
    return {
      sampleRate: this.sampleRate,
      numberOfChannels: samples.length,
      length: samples[0]!.length,
      getChannelData: (index: number) => samples[index]!,
    };
  }
}

beforeEach(() => {
  channels = [[0, 1, -1]];
  contexts = [];
  decoded = [];
  constructorError = null;
  decodeError = null;
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const input = (bytes = [1, 2, 3, 4]) => new Blob([new Uint8Array(bytes)], { type: "audio/webm" });

const recording = (status: RecordingStatus, file: File | null): Recording => ({
  id: "note",
  status,
  duration: 1,
  muted: false,
  level: 0,
  completed: status === "completed",
  file,
  finishReason: status === "completed" ? "stopped" : null,
  pause: () => {},
  resume: () => {},
  mute: () => {},
  unmute: () => {},
  stop: () => Promise.resolve(file),
  cancel: () => {},
  afterFinish: () => Promise.resolve(file),
  subscribe: () => () => {},
});

const parse = async (blob: Blob) => {
  const view = new DataView(await readBytes(blob));
  const tag = (offset: number) =>
    String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(offset + i)));
  return {
    size: view.byteLength,
    riff: tag(0),
    riffSize: view.getUint32(4, true),
    wave: tag(8),
    fmt: tag(12),
    fmtSize: view.getUint32(16, true),
    format: view.getUint16(20, true),
    channelCount: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitsPerSample: view.getUint16(34, true),
    data: tag(36),
    dataSize: view.getUint32(40, true),
    samples: Array.from({ length: (view.byteLength - 44) / 2 }, (_, i) =>
      view.getInt16(44 + i * 2, true),
    ),
  };
};

const expectRejection = async (promise: Promise<unknown>, code: AudioKitErrorCode) => {
  const error = await promise.then(
    () => expect.unreachable(),
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AudioKitError);
  expect((error as AudioKitError).code).toBe(code);
  return error as AudioKitError;
};

describe("toWav", () => {
  it("writes a mono 16-bit PCM WAV at 44100 Hz by default", async () => {
    const result = await toWav(input());

    expect(result.type).toBe("audio/wav");
    expect(contexts).toEqual([[1, 1, 44100]]);
    expect(await parse(result)).toEqual({
      size: 50,
      riff: "RIFF",
      riffSize: 42,
      wave: "WAVE",
      fmt: "fmt ",
      fmtSize: 16,
      format: 1,
      channelCount: 1,
      sampleRate: 44100,
      byteRate: 88200,
      blockAlign: 2,
      bitsPerSample: 16,
      data: "data",
      dataSize: 6,
      samples: [0, 32767, -32768],
    });
  });

  it("passes the bytes of the blob to the decoder", async () => {
    await toWav(input([9, 8, 7]));

    expect(decoded).toEqual([[9, 8, 7]]);
  });

  it("uses the requested sample rate", async () => {
    const wav = await parse(await toWav(input(), { sampleRate: 16000 }));

    expect(contexts).toEqual([[1, 1, 16000]]);
    expect(wav.sampleRate).toBe(16000);
    expect(wav.byteRate).toBe(32000);
  });

  it("interleaves the channels of stereo audio", async () => {
    channels = [
      [1, 0],
      [-1, 1],
    ];

    const wav = await parse(await toWav(input()));

    expect(wav.channelCount).toBe(2);
    expect(wav.blockAlign).toBe(4);
    expect(wav.byteRate).toBe(176400);
    expect(wav.dataSize).toBe(8);
    expect(wav.riffSize).toBe(44);
    expect(wav.samples).toEqual([32767, -32768, 0, 32767]);
  });

  it("scales samples to 16 bits and clips those outside -1…1", async () => {
    channels = [[2, -3, 0.5, -0.5]];

    const { samples } = await parse(await toWav(input()));

    expect(samples.slice(0, 2)).toEqual([32767, -32768]);
    expect(Math.abs(samples[2]! - 16384)).toBeLessThanOrEqual(1);
    expect(Math.abs(samples[3]! + 16384)).toBeLessThanOrEqual(1);
  });

  it("converts the file of a completed recording", async () => {
    const file = new File([new Uint8Array([5, 6])], "note.webm", { type: "audio/webm" });

    const result = await toWav(recording("completed", file));

    expect(result.type).toBe("audio/wav");
    expect(decoded).toEqual([[5, 6]]);
  });

  it.each<RecordingStatus>(["recording", "paused", "finishing", "cancelled", "failed"])(
    "rejects a %s recording with INVALID_STATE",
    async (status) => {
      await expectRejection(toWav(recording(status, null)), "INVALID_STATE");
      expect(contexts).toEqual([]);
    },
  );

  it("rejects with UNSUPPORTED without OfflineAudioContext", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);

    await expectRejection(toWav(input()), "UNSUPPORTED");
  });

  it.each([0, -8000, 22050.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects sampleRate %s with INVALID_OPTION",
    async (sampleRate) => {
      await expectRejection(toWav(input(), { sampleRate }), "INVALID_OPTION");
    },
  );

  it("rejects with INVALID_OPTION when the context cannot be created", async () => {
    constructorError = new DOMException("out of range", "NotSupportedError");

    const error = await expectRejection(toWav(input(), { sampleRate: 1 }), "INVALID_OPTION");

    expect(error.cause).toBe(constructorError);
  });

  it("rejects with CONVERSION_FAILED when decoding fails", async () => {
    decodeError = new DOMException("bad data", "EncodingError");

    const error = await expectRejection(toWav(input()), "CONVERSION_FAILED");

    expect(error.cause).toBe(decodeError);
  });
});

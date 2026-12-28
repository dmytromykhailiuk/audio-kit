import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioRecorder } from "../src/recorder";
import type { AudioRecorderOptions, Recording, RecordingStatus } from "../src/types";
import {
  type RecordingFakes,
  installRecordingFakes,
  settle,
  useFakeClock,
} from "./helpers/recording";

const originalArrayBuffer = Object.getOwnPropertyDescriptor(Blob.prototype, "arrayBuffer");

let fakes: RecordingFakes;
let reads: { resolve(): void; reject(error: unknown): void }[];

const readBytes = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

beforeEach(() => {
  fakes = installRecordingFakes();
  fakes.stopMode = "manual";
  fakes.supportedTypes = ["audio/wav", "audio/x-wav", "audio/webm", "audio/mp4", "audio/ogg"];
  reads = [];
  Object.defineProperty(Blob.prototype, "arrayBuffer", {
    configurable: true,
    writable: true,
    value(this: Blob) {
      return new Promise((resolve, reject) => {
        reads.push({ resolve: () => resolve(readBytes(this)), reject });
      });
    },
  });
  useFakeClock();
});

afterEach(() => {
  vi.useRealTimers();
  fakes.restore();
  if (originalArrayBuffer) {
    Object.defineProperty(Blob.prototype, "arrayBuffer", originalArrayBuffer);
  } else {
    Reflect.deleteProperty(Blob.prototype, "arrayBuffer");
  }
});

const wav = (audio: number[]): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(44 + audio.length);
  const view = new DataView(bytes.buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + audio.length, true);
  writeTag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, audio.length, true);
  bytes.set(audio, 44);
  return bytes;
};

const contentOf = async (blob: Blob | null): Promise<number[]> => [
  ...new Uint8Array(await readBytes(blob!)),
];

const start = async (options: AudioRecorderOptions = {}) => {
  const recorder = createAudioRecorder({ mimeType: "audio/wav", maxSize: 1_000_000, ...options });
  const recording = await recorder.start({ id: "note" });
  return { recorder, recording };
};

const recordTwoChunks = (): void => {
  vi.advanceTimersByTime(1000);
  fakes.recorder.emitData(wav([1, 2]));
  fakes.recorder.finalData = wav([3, 4]);
};

const track = (recording: Recording): RecordingStatus[] => {
  const statuses: RecordingStatus[] = [];
  recording.subscribe(({ status }) => statuses.push(status));
  statuses.length = 0;
  return statuses;
};

const finishReads = (): void => {
  for (const { resolve } of reads) resolve();
};

describe("a WAV recording in several chunks", () => {
  it("is finishing until the chunks are merged into one file", async () => {
    const { recorder, recording } = await start();
    recordTwoChunks();
    const settled = vi.fn();
    const finished = recording.afterFinish();
    finished.then(settled);
    const stopped = recording.stop();
    stopped.then(settled);
    const statuses = track(recording);

    fakes.recorder.flush();
    await settle();

    expect(recording.status).toBe("finishing");
    expect(recording.completed).toBe(false);
    expect(recording.file).toBeNull();
    expect(recorder.recording).toBe(recording);
    expect(settled).not.toHaveBeenCalled();
    expect(statuses).toEqual([]);

    finishReads();
    const file = await stopped;

    expect(await finished).toBe(file);
    expect(recording.file).toBe(file);
    expect(recording.status).toBe("completed");
    expect(recording.finishReason).toBe("stopped");
    expect(recording.duration).toBe(1);
    expect(recorder.recording).toBeNull();
    expect(statuses).toEqual(["completed"]);
    expect(file?.name).toBe("note.wav");
    expect(file?.type).toBe("audio/wav");
    expect(await contentOf(file)).toEqual([...wav([1, 2, 3, 4])]);
  });

  it("keeps the recording's own WAV type", async () => {
    const { recording } = await start({ mimeType: "audio/x-wav" });
    recordTwoChunks();
    const stopped = recording.stop();
    fakes.recorder.flush();
    finishReads();
    const file = await stopped;

    expect(file?.name).toBe("note.wav");
    expect(file?.type).toBe("audio/x-wav");
    expect(await contentOf(file)).toEqual([...wav([1, 2, 3, 4])]);
  });

  it("has settled its state when the completion is announced", async () => {
    const { recorder, recording } = await start();
    recordTwoChunks();
    const seen: unknown[] = [];
    recording.subscribe(({ status, file }) => {
      if (status === "completed") seen.push([file?.name, recorder.recording]);
    });
    const stopped = recording.stop();
    fakes.recorder.flush();
    finishReads();
    await stopped;

    expect(seen).toEqual([["note.wav", null]]);
  });

  it("releases the microphone before the merge", async () => {
    const { recording } = await start();
    recordTwoChunks();
    let trackState: string | undefined;
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = function (this: Blob) {
      trackState ??= fakes.track.readyState;
      return arrayBuffer.call(this);
    };
    recording.stop();
    fakes.recorder.flush();

    expect(trackState).toBe("ended");
    expect(recording.status).toBe("finishing");
  });

  it("announces finishing when the MediaRecorder stopped by itself", async () => {
    const { recording } = await start();
    recordTwoChunks();
    const statuses = track(recording);

    fakes.recorder.flush();

    expect(statuses).toEqual(["finishing"]);
    expect(recording.finishReason).toBe("interrupted");
    const finished = recording.afterFinish();
    finishReads();
    expect(await contentOf(await finished)).toEqual([...wav([1, 2, 3, 4])]);
    expect(statuses).toEqual(["finishing", "completed"]);
    expect(recording.finishReason).toBe("interrupted");
  });

  it("can be cancelled from the finishing notification", async () => {
    const { recorder, recording } = await start();
    recordTwoChunks();
    const finished = recording.afterFinish();
    recording.subscribe(({ status }) => {
      if (status === "finishing") recording.cancel();
    });

    fakes.recorder.flush();
    finishReads();

    expect(await finished).toBeNull();
    await settle();
    expect(recording.status).toBe("cancelled");
    expect(recording.file).toBeNull();
    expect(recorder.recording).toBeNull();
  });

  it.each(["resolves", "rejects"])("ignores a merge that %s after cancel()", async (outcome) => {
    const { recorder, recording } = await start();
    recordTwoChunks();
    const finished = recording.afterFinish();
    const stopped = recording.stop();
    fakes.recorder.flush();
    const statuses = track(recording);

    recording.cancel();

    expect(recording.status).toBe("cancelled");
    expect(recorder.recording).toBeNull();
    expect(await finished).toBeNull();
    expect(await stopped).toBeNull();

    const next = await recorder.start({ id: "next" });
    expect(reads).toHaveLength(2);
    if (outcome === "resolves") {
      finishReads();
    } else {
      for (const { reject } of reads) reject(new Error("unreadable"));
    }
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(recording.status).toBe("cancelled");
    expect(recording.file).toBeNull();
    expect(recording.completed).toBe(false);
    expect(recording.finishReason).toBeNull();
    expect(await recording.afterFinish()).toBeNull();
    expect(statuses).toEqual(["cancelled"]);
    expect(recorder.recording).toBe(next);
    next.cancel();
  });

  it("keeps the plainly joined data when the chunks cannot be read", async () => {
    const { recording } = await start();
    recordTwoChunks();
    const stopped = recording.stop();
    fakes.recorder.flush();
    reads[0]!.reject(new DOMException("unreadable", "NotReadableError"));
    const file = await stopped;

    expect(recording.status).toBe("completed");
    expect(file?.name).toBe("note.wav");
    expect(file?.type).toBe("audio/wav");
    expect(await contentOf(file)).toEqual([...wav([1, 2]), ...wav([3, 4])]);
  });

  it("is cancelled without merging when it is shorter than minDuration", async () => {
    const { recording } = await start({ minDuration: 2 });
    recordTwoChunks();
    const stopped = recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("cancelled");
    expect(await stopped).toBeNull();
    expect(reads).toHaveLength(0);
  });
});

describe("recordings that need no merge", () => {
  it("completes WAV from a single chunk synchronously", async () => {
    const { recording } = await start();
    vi.advanceTimersByTime(1000);
    fakes.recorder.finalData = wav([1, 2]);
    recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
    expect(recording.file?.name).toBe("note.wav");
    expect(reads).toHaveLength(0);
    expect(await contentOf(recording.file)).toEqual([...wav([1, 2])]);
  });

  it.each([
    ["audio/webm", "note.webm"],
    ["audio/mp4", "note.m4a"],
    ["audio/ogg", "note.ogg"],
  ])("completes %s from several chunks synchronously", async (mimeType, name) => {
    const { recording } = await start({ mimeType });
    recordTwoChunks();
    recording.stop();
    fakes.recorder.flush();

    expect(recording.status).toBe("completed");
    expect(recording.file?.name).toBe(name);
    expect(recording.file?.type).toBe(mimeType);
    expect(reads).toHaveLength(0);
    expect(await contentOf(recording.file)).toEqual([...wav([1, 2]), ...wav([3, 4])]);
  });
});

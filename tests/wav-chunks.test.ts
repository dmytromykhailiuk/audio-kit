import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergeWavChunks } from "../src/wav-chunks";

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

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

const uint32 = (value: number): number[] => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];

const subchunk = (tag: string, content: number[], declaredSize = content.length): number[] => [
  ...ascii(tag),
  ...uint32(declaredSize),
  ...content,
  ...(content.length % 2 ? [0] : []),
];

const FORMAT = [1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0];
const FMT = subchunk("fmt ", FORMAT);

const riff = (...subchunks: number[][]): number[] => {
  const body = subchunks.flat();
  return [...ascii("RIFF"), ...uint32(4 + body.length), ...ascii("WAVE"), ...body];
};

const wav = (audio: number[]): number[] => riff(FMT, subchunk("data", audio));

const merge = async (...chunks: number[][]): Promise<number[]> => {
  const parts = await mergeWavChunks(chunks.map((chunk) => new Blob([new Uint8Array(chunk)])));
  return [...new Uint8Array(await readBytes(new Blob(parts)))];
};

describe("mergeWavChunks", () => {
  it("joins complete WAV files into one with correct sizes and all audio in order", async () => {
    const merged = await merge(wav([1, 2, 3, 4]), wav([5, 6]), wav([7, 8, 9, 10]));

    expect(merged).toEqual(wav([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(String.fromCharCode(...merged).split("RIFF")).toHaveLength(2);
    expect(merged.slice(4, 8)).toEqual(uint32(merged.length - 8));
    expect(merged.slice(40, 44)).toEqual(uint32(merged.length - 44));
  });

  it("writes sizes that need more than one byte", async () => {
    const audio = Array.from({ length: 40_000 }, (_, index) => index % 251);

    const merged = await merge(wav(audio), wav(audio));

    expect(merged.length).toBe(80_044);
    expect(merged.slice(4, 8)).toEqual(uint32(80_036));
    expect(merged.slice(40, 44)).toEqual(uint32(80_000));
  });

  it("keeps a header longer than 44 bytes, including padded subchunks", async () => {
    const extra = subchunk("LIST", [100, 97, 116]);
    const chunk = (audio: number[]) => riff(FMT, extra, subchunk("data", audio));

    expect(await merge(chunk([1, 2]), chunk([3, 4]))).toEqual(chunk([1, 2, 3, 4]));
  });

  it("finds the audio of chunks whose headers have different lengths", async () => {
    const long = riff(FMT, subchunk("LIST", [9, 9, 9, 9]), subchunk("data", [3, 4]));

    expect(await merge(wav([1, 2]), long)).toEqual(wav([1, 2, 3, 4]));
  });

  it("drops subchunks after the audio", async () => {
    const chunk = (audio: number[]) =>
      riff(FMT, subchunk("data", audio), subchunk("LIST", [9, 9, 9, 9]));

    expect(await merge(chunk([1, 2]), chunk([3, 4]))).toEqual(wav([1, 2, 3, 4]));
  });

  it("does not take the padding byte for audio", async () => {
    expect(await merge(wav([1, 2, 3]), wav([4]))).toEqual(wav([1, 2, 3, 4]));
  });

  it("accepts header-only chunks in any position", async () => {
    expect(await merge(wav([]), wav([1, 2]), wav([]), wav([3, 4]), wav([]))).toEqual(
      wav([1, 2, 3, 4]),
    );
  });

  it("adds nothing from a WAV header that has no data subchunk", async () => {
    expect(await merge(wav([1, 2]), riff(FMT), wav([3, 4]))).toEqual(wav([1, 2, 3, 4]));
  });

  it("adds chunks without a header whole", async () => {
    expect(await merge(wav([1, 2]), [3, 4], Array(20).fill(7), wav([5, 6]))).toEqual(
      wav([1, 2, 3, 4, ...Array(20).fill(7), 5, 6]),
    );
  });

  it.each([0, 0xffffffff])("takes everything when the declared size is %s", async (size) => {
    const chunk = (audio: number[]) => riff(FMT, subchunk("data", audio, size));

    expect(await merge(chunk([1, 2]), chunk([3, 4]))).toEqual(wav([1, 2, 3, 4]));
  });

  it("takes the available bytes when the declared size is larger", async () => {
    const chunk = (audio: number[]) => riff(FMT, subchunk("data", audio, 1000));

    expect(await merge(chunk([1, 2]), chunk([3, 4]))).toEqual(wav([1, 2, 3, 4]));
  });

  it.each([
    ["has no header", [1, 2, 3, 4]],
    ["is RIFF but not WAVE", [...ascii("RIFF"), ...uint32(4), ...ascii("AVI ")]],
    ["has no data subchunk", riff(FMT)],
  ])("returns the chunks unchanged when the first one %s", async (_, first) => {
    const chunks = [new Blob([new Uint8Array(first)]), new Blob([new Uint8Array(wav([1, 2]))])];

    const parts = await mergeWavChunks(chunks);

    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(chunks[0]);
    expect(parts[1]).toBe(chunks[1]);
  });
});

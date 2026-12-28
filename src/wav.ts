import { AudioKitError } from "./errors";
import type { Recording, ToWavOptions } from "./types";

const DEFAULT_SAMPLE_RATE = 44100;
const HEADER_SIZE = 44;
const BYTES_PER_SAMPLE = 2;

const encodeWav = (channels: readonly Float32Array[], sampleRate: number): ArrayBuffer => {
  const blockAlign = channels.length * BYTES_PER_SAMPLE;
  const frames = channels[0]?.length ?? 0;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(HEADER_SIZE + dataSize);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
  };

  writeTag(0, "RIFF");
  view.setUint32(4, HEADER_SIZE - 8 + dataSize, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BYTES_PER_SAMPLE * 8, true);
  writeTag(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = HEADER_SIZE;
  for (let frame = 0; frame < frames; frame++) {
    for (const channel of channels) {
      const sample = Math.max(-1, Math.min(1, channel[frame]!));
      view.setInt16(offset, Math.round(sample * (sample < 0 ? 0x8000 : 0x7fff)), true);
      offset += BYTES_PER_SAMPLE;
    }
  }
  return buffer;
};

const readBlob = (source: Blob | Recording): Blob => {
  if (!("completed" in source)) return source;
  if (!source.completed || !source.file) {
    throw new AudioKitError("INVALID_STATE", "The recording is not completed.");
  }
  return source.file;
};

const createContext = (sampleRate: number): OfflineAudioContext => {
  if (typeof OfflineAudioContext === "undefined") {
    throw new AudioKitError("UNSUPPORTED", "OfflineAudioContext is not available.");
  }
  const message = `Invalid sampleRate: ${sampleRate}.`;
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new AudioKitError("INVALID_OPTION", message);
  }
  try {
    return new OfflineAudioContext(1, 1, sampleRate);
  } catch (cause) {
    throw new AudioKitError("INVALID_OPTION", message, { cause });
  }
};

/**
 * Converts audio or a completed recording to a 16-bit PCM WAV blob, keeping all channels.
 * Rejects with an `AudioKitError`. The whole decoded audio is held in memory.
 */
export const toWav = async (
  source: Blob | Recording,
  options: ToWavOptions = {},
): Promise<Blob> => {
  const blob = readBlob(source);
  const context = createContext(options.sampleRate ?? DEFAULT_SAMPLE_RATE);
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) =>
      audio.getChannelData(index),
    );
    return new Blob([encodeWav(channels, audio.sampleRate)], { type: "audio/wav" });
  } catch (cause) {
    throw new AudioKitError("CONVERSION_FAILED", "The audio could not be converted to WAV.", {
      cause,
    });
  }
};

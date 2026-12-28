const RIFF_HEADER_SIZE = 12;
const SUBCHUNK_HEADER_SIZE = 8;
const UNKNOWN_SIZE = 0xffffffff;

const hasTag = (bytes: Uint8Array, offset: number, tag: string): boolean =>
  String.fromCharCode(...bytes.subarray(offset, offset + tag.length)) === tag;

const isWav = (bytes: Uint8Array): boolean => hasTag(bytes, 0, "RIFF") && hasTag(bytes, 8, "WAVE");

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const findDataOffset = (bytes: Uint8Array): number | null => {
  const view = viewOf(bytes);
  let offset = RIFF_HEADER_SIZE;
  while (offset + SUBCHUNK_HEADER_SIZE <= bytes.length) {
    const contentOffset = offset + SUBCHUNK_HEADER_SIZE;
    if (hasTag(bytes, offset, "data")) return contentOffset;
    const size = view.getUint32(offset + 4, true);
    offset = contentOffset + size + (size % 2);
  }
  return null;
};

const readAudio = (bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
  if (!isWav(bytes)) return bytes;
  const dataOffset = findDataOffset(bytes);
  if (dataOffset === null) return bytes.subarray(bytes.length);
  const size = viewOf(bytes).getUint32(dataOffset - 4, true);
  if (size === 0 || size === UNKNOWN_SIZE) return bytes.subarray(dataOffset);
  return bytes.subarray(dataOffset, dataOffset + size);
};

export const mergeWavChunks = async (chunks: readonly Blob[]): Promise<BlobPart[]> => {
  const files = await Promise.all(
    chunks.map(async (chunk) => new Uint8Array(await chunk.arrayBuffer())),
  );
  const [first] = files;
  const dataOffset = first && isWav(first) ? findDataOffset(first) : null;
  if (!first || dataOffset === null) return [...chunks];

  const audio = files.map(readAudio);
  const total = audio.reduce((sum, { length }) => sum + length, 0);
  const header = first.slice(0, dataOffset);
  const view = viewOf(header);
  view.setUint32(4, dataOffset - 8 + total, true);
  view.setUint32(dataOffset - 4, total, true);
  return [header, ...audio];
};

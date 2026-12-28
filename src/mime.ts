const DEFAULT_MIME_TYPES: readonly string[] = [
  "audio/webm;codecs=opus",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/webm",
];

const EXTENSIONS = new Map([
  ["audio/webm", "webm"],
  ["audio/mp4", "m4a"],
  ["audio/x-m4a", "m4a"],
  ["audio/ogg", "ogg"],
  ["audio/wav", "wav"],
  ["audio/wave", "wav"],
  ["audio/x-wav", "wav"],
  ["audio/aac", "aac"],
  ["audio/mpeg", "mp3"],
  ["audio/mp3", "mp3"],
]);

export const selectMimeType = (
  preferred: string | readonly string[] = DEFAULT_MIME_TYPES,
): string | undefined => {
  const candidates = typeof preferred === "string" ? [preferred] : preferred;
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
};

export const getExtension = (mimeType: string): string => {
  const [type = ""] = mimeType.split(";");
  return EXTENSIONS.get(type.trim().toLowerCase()) ?? "webm";
};

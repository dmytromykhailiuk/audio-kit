/** Stable identifier of what went wrong. */
export type AudioKitErrorCode =
  | "UNSUPPORTED"
  | "INVALID_OPTION"
  | "INVALID_STATE"
  | "ABORTED"
  | "PERMISSION_DENIED"
  | "MICROPHONE_NOT_FOUND"
  | "MICROPHONE_UNAVAILABLE"
  | "RECORDING_FAILED"
  | "LOAD_FAILED"
  | "PLAYBACK_BLOCKED"
  | "PLAYBACK_FAILED"
  | "CONVERSION_FAILED";

/** The only error class of the library. Branch on `code`, not on `message`. */
export class AudioKitError extends Error {
  readonly code: AudioKitErrorCode;
  readonly cause?: unknown;

  constructor(code: AudioKitErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "AudioKitError";
    this.code = code;
    this.cause = options?.cause;
  }
}

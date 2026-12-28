import type { AudioKitError } from "./errors";

/** Removes the subscription. Calling it again does nothing. */
export type Unsubscribe = () => void;

/** Where a recording is in its life cycle. */
export type RecordingStatus =
  | "recording"
  | "paused"
  | "finishing"
  | "completed"
  | "cancelled"
  | "failed";

/** What made a recording finish. */
export type FinishReason = "stopped" | "max-duration" | "max-size" | "interrupted";

/** A single recording, from the first audio to the finished file. Times are in seconds. */
export interface Recording {
  readonly id: string;
  readonly status: RecordingStatus;
  /** Recorded time without pauses. */
  readonly duration: number;
  readonly muted: boolean;
  /** Microphone volume from 0 to 1, or 0 while not recording. */
  readonly level: number;
  readonly completed: boolean;
  /** `null` until the recording is completed. */
  readonly file: File | null;
  readonly finishReason: FinishReason | null;
  pause(): void;
  resume(): void;
  mute(): void;
  unmute(): void;
  /** Finishes the recording and resolves like `afterFinish()`. */
  stop(): Promise<File | null>;
  /** Discards the recording. */
  cancel(): void;
  /**
   * Resolves with the file, or with `null` for a cancelled or too short recording.
   * Rejects with `RECORDING_FAILED` if the recording broke without any data.
   */
  afterFinish(): Promise<File | null>;
  /** Calls the listener immediately and on every change. */
  subscribe(listener: (recording: Recording) => void): Unsubscribe;
}

/** Options of `createAudioRecorder()`. Durations are in seconds, sizes in bytes. */
export interface AudioRecorderOptions {
  /** Preferred formats, in order. */
  mimeType?: string | readonly string[];
  constraints?: MediaTrackConstraints;
  bitsPerSecond?: number;
  maxDuration?: number;
  /** Soft limit: the file may exceed it by about one second of audio. */
  maxSize?: number;
  /** Shorter recordings are cancelled. */
  minDuration?: number;
  /** Pause while the tab is hidden. Defaults to `true`. */
  pauseWhenHidden?: boolean;
}

/** Options of a single `start()`; the limits override the recorder options. */
export interface StartOptions {
  id?: string;
  maxDuration?: number;
  maxSize?: number;
}

/** Records the microphone, one recording at a time. */
export interface AudioRecorder {
  /** The active recording, or `null`. */
  readonly recording: Recording | null;
  start(options?: StartOptions): Promise<Recording>;
  /** Stops the active recording, or cancels a start that is still waiting for the microphone. */
  stop(): Promise<File | null>;
  /** Calls the listener immediately and whenever a recording starts or ends. */
  subscribe(listener: (recording: Recording | null) => void): Unsubscribe;
}

/** A finished recording, audio data, or a string passed to `load` (a URL without `load`). */
export type AudioSource = Recording | Blob | string;

/** What the player is doing. */
export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";

/** Audio returned by `load`: data or a URL. An empty value means it was not found. */
export type LoadedAudio = Blob | string | null | undefined;

/** Options of `createAudioPlayer()`. */
export interface AudioPlayerOptions {
  /** Finds the audio of a string source. */
  load?: (id: string) => LoadedAudio | Promise<LoadedAudio>;
}

/** Options of a single `play()`. */
export interface PlayOptions {
  id?: string;
  loop?: boolean;
  /** Known duration in seconds. */
  duration?: number;
}

/** A started playback. */
export interface Playback {
  readonly id: string | null;
  /** Resolves when the audio ends or is stopped, rejects when it fails. */
  afterFinish(): Promise<"ended" | "stopped">;
}

/** Plays one sound at a time. Times are in seconds. */
export interface AudioPlayer {
  readonly status: PlayerStatus;
  readonly id: string | null;
  readonly currentTime: number;
  readonly duration: number | null;
  /** From 0 to 1, or 0 while the duration is unknown. */
  readonly progress: number;
  readonly error: AudioKitError | null;
  /** Plays from the beginning, replacing the current sound. */
  play(source: AudioSource, options?: PlayOptions): Promise<Playback>;
  /** Plays, pauses or resumes the source. */
  toggle(source: AudioSource, options?: PlayOptions): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  seek(seconds: number): void;
  stop(): void;
  /** Calls the listener immediately and on every change. */
  subscribe(listener: (player: AudioPlayer) => void): Unsubscribe;
}

/** Options of `toWav()`. */
export interface ToWavOptions {
  /** Defaults to 44100. */
  sampleRate?: number;
}

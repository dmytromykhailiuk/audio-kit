import { describe, expectTypeOf, it } from "vitest";
import {
  AudioKitError,
  type AudioKitErrorCode,
  type AudioPlayer,
  type AudioPlayerOptions,
  type AudioRecorder,
  type AudioRecorderOptions,
  type AudioSource,
  type FinishReason,
  type LoadedAudio,
  type PlayOptions,
  type Playback,
  type PlayerStatus,
  type Recording,
  type RecordingStatus,
  type StartOptions,
  type ToWavOptions,
  type Unsubscribe,
  createAudioPlayer,
  createAudioRecorder,
  isRecordingSupported,
  toWav,
} from "../src/index";

describe("types", () => {
  it("types the exported functions", () => {
    expectTypeOf(createAudioRecorder).toEqualTypeOf<
      (options?: AudioRecorderOptions) => AudioRecorder
    >();
    expectTypeOf(createAudioPlayer).toEqualTypeOf<(options?: AudioPlayerOptions) => AudioPlayer>();
    expectTypeOf(toWav).toEqualTypeOf<
      (source: Blob | Recording, options?: ToWavOptions) => Promise<Blob>
    >();
    expectTypeOf(isRecordingSupported).toEqualTypeOf<() => boolean>();
  });

  it("types the unions", () => {
    expectTypeOf<Unsubscribe>().toEqualTypeOf<() => void>();
    expectTypeOf<RecordingStatus>().toEqualTypeOf<
      "recording" | "paused" | "finishing" | "completed" | "cancelled" | "failed"
    >();
    expectTypeOf<FinishReason>().toEqualTypeOf<
      "stopped" | "max-duration" | "max-size" | "interrupted"
    >();
    expectTypeOf<PlayerStatus>().toEqualTypeOf<
      "idle" | "loading" | "playing" | "paused" | "error"
    >();
    expectTypeOf<AudioSource>().toEqualTypeOf<Recording | Blob | string>();
    expectTypeOf<LoadedAudio>().toEqualTypeOf<Blob | string | null | undefined>();
    expectTypeOf<AudioKitErrorCode>().toEqualTypeOf<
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
      | "CONVERSION_FAILED"
    >();
  });

  it("types a recording", () => {
    expectTypeOf<Recording>().toEqualTypeOf<{
      readonly id: string;
      readonly status: RecordingStatus;
      readonly duration: number;
      readonly muted: boolean;
      readonly level: number;
      readonly completed: boolean;
      readonly file: File | null;
      readonly finishReason: FinishReason | null;
      pause(): void;
      resume(): void;
      mute(): void;
      unmute(): void;
      stop(): Promise<File | null>;
      cancel(): void;
      afterFinish(): Promise<File | null>;
      subscribe(listener: (recording: Recording) => void): Unsubscribe;
    }>();
  });

  it("types the recorder and its options", () => {
    expectTypeOf<AudioRecorder>().toEqualTypeOf<{
      readonly recording: Recording | null;
      start(options?: StartOptions): Promise<Recording>;
      stop(): Promise<File | null>;
      subscribe(listener: (recording: Recording | null) => void): Unsubscribe;
    }>();
    expectTypeOf<AudioRecorderOptions>().toEqualTypeOf<{
      mimeType?: string | readonly string[];
      constraints?: MediaTrackConstraints;
      bitsPerSecond?: number;
      maxDuration?: number;
      maxSize?: number;
      minDuration?: number;
      pauseWhenHidden?: boolean;
    }>();
    expectTypeOf<StartOptions>().toEqualTypeOf<{
      id?: string;
      maxDuration?: number;
      maxSize?: number;
    }>();
  });

  it("types the player and its options", () => {
    expectTypeOf<AudioPlayer>().toEqualTypeOf<{
      readonly status: PlayerStatus;
      readonly id: string | null;
      readonly currentTime: number;
      readonly duration: number | null;
      readonly progress: number;
      readonly error: AudioKitError | null;
      play(source: AudioSource, options?: PlayOptions): Promise<Playback>;
      toggle(source: AudioSource, options?: PlayOptions): Promise<void>;
      pause(): void;
      resume(): Promise<void>;
      seek(seconds: number): void;
      stop(): void;
      subscribe(listener: (player: AudioPlayer) => void): Unsubscribe;
    }>();
    expectTypeOf<Playback>().toEqualTypeOf<{
      readonly id: string | null;
      afterFinish(): Promise<"ended" | "stopped">;
    }>();
    expectTypeOf<AudioPlayerOptions>().toEqualTypeOf<{
      load?: (id: string) => LoadedAudio | Promise<LoadedAudio>;
    }>();
    expectTypeOf<PlayOptions>().toEqualTypeOf<{
      id?: string;
      loop?: boolean;
      duration?: number;
    }>();
    expectTypeOf<ToWavOptions>().toEqualTypeOf<{ sampleRate?: number }>();
  });

  it("types the error class", () => {
    expectTypeOf<AudioKitError>().toMatchTypeOf<Error>();
    expectTypeOf<AudioKitError["code"]>().toEqualTypeOf<AudioKitErrorCode>();
    expectTypeOf<AudioKitError["cause"]>().toEqualTypeOf<unknown>();
    expectTypeOf(AudioKitError).constructorParameters.toEqualTypeOf<
      [code: AudioKitErrorCode, message: string, options?: { cause?: unknown }]
    >();
  });
});

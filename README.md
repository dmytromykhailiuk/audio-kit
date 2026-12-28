# @dmytromykhailiuk/audio-kit

Audio recording and playback for the browser: record the microphone, watch the volume level, play new or stored recordings and export them to WAV. No events to wire up, one subscription per object. Zero dependencies.

> **Docs:** the full documentation lives in [Docs](https://dmytromykhailiuk.github.io/audio-kit/). This README is the short form.

**Why this exists.** `MediaRecorder`, `getUserMedia`, `AudioContext` and `<audio>` are all event-based and leave the hard parts to you: collecting chunks, releasing the microphone, picking a format each browser can write, counting the duration across pauses, coping with files that report `duration = Infinity`, and keeping the UI in step. This package puts that behind three independent functions.

- `createAudioRecorder()` gives a `Recording` with a status, duration, volume level and, once finished, a standard `File`.
- `createAudioPlayer()` plays one sound at a time: a recording, a `Blob`, a URL or an id that your `load` function resolves.
- `toWav()` converts a recording or any audio `Blob` to 16-bit PCM WAV.
- Every object has getters and one `subscribe()`, which fits `useSyncExternalStore` and signals.
- Every failure is an `AudioKitError` with a stable `code`.
- Safe to import and create on the server.

## Install

```sh
npm install @dmytromykhailiuk/audio-kit
```

The package ships ESM and CJS builds with TypeScript declarations and has no dependencies.

## Quick start

```ts
import { createAudioPlayer, createAudioRecorder } from "@dmytromykhailiuk/audio-kit";

const recorder = createAudioRecorder({ maxDuration: 120 });
const player = createAudioPlayer();

startButton.onclick = async () => {
  const recording = await recorder.start();

  recording.subscribe(({ status, duration, level }) => {
    label.textContent = `${status} ${duration.toFixed(1)}s`;
    meter.style.width = `${level * 100}%`;
  });

  recording.afterFinish().then((file) => {
    if (file) void player.play(recording);
  });
};

stopButton.onclick = () => recorder.stop();
```

All times are in seconds, all sizes in bytes.

## Recorder

```ts
import { createAudioRecorder, isRecordingSupported } from "@dmytromykhailiuk/audio-kit";

const recorder = createAudioRecorder({
  maxSize: 5 * 1024 * 1024,
  minDuration: 1,
});

if (isRecordingSupported()) {
  const recording = await recorder.start({ id: "note-1", maxDuration: 60 });
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `mimeType` | see [Browser support](#browser-support) | A format or a list of formats in order of preference. The first one the browser can record is used; if none is, the browser chooses. |
| `constraints` | `true` | `MediaTrackConstraints` for the microphone. |
| `bitsPerSecond` | browser default | Audio bit rate. |
| `maxDuration` | no limit | Finishes the recording after this much recorded time, pauses excluded. |
| `maxSize` | no limit | Finishes the recording when the data reaches this size. A soft limit: the file may exceed it by about one second of audio. WAV recorded in pieces is [merged into one file](#browser-support). |
| `minDuration` | `0` | A shorter recording is cancelled, so its `file` stays `null`. |
| `pauseWhenHidden` | `true` | Pauses while the tab is hidden and resumes when it is shown again. A manual `pause()` is never resumed automatically. |

`maxDuration`, `maxSize` and `bitsPerSecond` must be positive finite numbers and `minDuration` a finite number from 0, otherwise `createAudioRecorder()` throws `INVALID_OPTION`. There is no size or duration limit unless you set one.

| Member | Meaning |
| --- | --- |
| `start(options?): Promise<Recording>` | Asks for the microphone and starts recording. `StartOptions`: `id` (default: `crypto.randomUUID()`), `maxDuration`, `maxSize`; the limits override the recorder options. |
| `stop(): Promise<File \| null>` | Stops the active recording. While the permission prompt is open it cancels the start: `start()` rejects with `ABORTED`. With nothing to stop it resolves with `null`. |
| `recording: Recording \| null` | The active recording. |
| `subscribe(listener)` | Calls the listener with `recording` or `null`, immediately and whenever a recording starts or ends. Returns an unsubscribe function. |

One recorder records one thing at a time. `start()` during an active recording rejects with `INVALID_STATE`; `await recorder.stop()` first. A second `start()` while the permission prompt is open returns the same promise.

### Recording

| Member | Meaning |
| --- | --- |
| `id: string` | The id from `start()`. |
| `status: RecordingStatus` | `"recording"`, `"paused"`, `"finishing"`, `"completed"`, `"cancelled"` or `"failed"`. |
| `duration: number` | Recorded time without pauses. |
| `muted: boolean` | Whether the microphone is muted. |
| `level: number` | Microphone volume from 0 to 1; 0 unless the status is `"recording"`. |
| `completed: boolean` | `true` exactly when `file` is set. |
| `file: File \| null` | `<id>.<extension>`, available once completed. |
| `finishReason: FinishReason \| null` | `"stopped"`, `"max-duration"`, `"max-size"` or `"interrupted"` (the microphone or the browser ended the recording). `null` while recording and after `cancel()`. |
| `pause()` / `resume()` | Pause and continue. |
| `mute()` / `unmute()` | Record silence while the duration keeps running. |
| `stop(): Promise<File \| null>` | Finishes the recording and resolves like `afterFinish()`. |
| `cancel()` | Discards the recording and releases the microphone. |
| `afterFinish(): Promise<File \| null>` | Resolves with the file, or `null` for a cancelled or too short recording; rejects with `RECORDING_FAILED` if the recording broke without any data. Works before and after the finish. |
| `subscribe(listener)` | Calls the listener with the recording, immediately and on every change. |

While recording, `duration` and `level` update every 50 ms, so a subscription fires up to 20 times a second. The `AudioContext` behind `level` is created only when you first call `subscribe()` or read `level`. The getters stay the same between notifications. A finished recording releases the microphone and drops its subscribers by itself, so there is nothing to destroy.

## Player

```ts
import { createAudioPlayer } from "@dmytromykhailiuk/audio-kit";

const player = createAudioPlayer({ load: (id) => api.getRecordingUrl(id) });

const unsubscribe = player.subscribe(({ status, progress }) => {
  button.textContent = status === "playing" ? "Pause" : "Play";
  bar.style.width = `${progress * 100}%`;
});

const playback = await player.play("note-1");
player.pause();
await player.resume();
player.seek(10);

const result = await playback.afterFinish(); // "ended" or "stopped"
```

`load(id)` receives every string passed to `play()` or `toggle()` and returns a `Blob`, a URL, or an empty value when there is nothing to play (possibly in a promise). Without `load` a string is a URL.

| Member | Meaning |
| --- | --- |
| `play(source, options?): Promise<Playback>` | Plays an `AudioSource` (a completed `Recording`, a `Blob` or a string) from the beginning, replacing the current sound. Resolves when the sound starts, or when it is stopped or replaced first. |
| `toggle(source, options?): Promise<void>` | The same source: pauses it if playing, resumes it if paused, stops it if still loading. Any other source: plays it. |
| `pause()` / `resume()` | Pause and continue. `pause()` while loading stops. |
| `seek(seconds)` | Moves within the playing or paused sound, clamped to its duration. |
| `stop()` | Stops and returns to `"idle"`. |
| `status: PlayerStatus` | `"idle"`, `"loading"`, `"playing"`, `"paused"` or `"error"`. |
| `id: string \| null` | `options.id`, the recording's id or the string itself; `null` for a `Blob` without an `id` and while idle. |
| `currentTime: number` | Position of the sound. |
| `duration: number \| null` | `null` while unknown. |
| `progress: number` | From 0 to 1, or 0 while the duration is unknown. |
| `error: AudioKitError \| null` | Why the last action or playback failed. |
| `subscribe(listener)` | Calls the listener with the player, immediately and on every change. |

`PlayOptions`: `id`, `loop` and `duration` (seconds, if you already know it). Playback starts at once for any source and never waits for the duration; with `load`, it starts as soon as `load` returns the data.

The duration comes from the `Recording` or from `options.duration`, and otherwise from the browser. Some recorded files carry none, so the browser reports `Infinity`; a separate silent audio element that never plays then measures it in the background. Until it is known, `duration` is `null` and `progress` is 0. The sound is not affected, even if measuring fails.

Measuring a `Blob` has no time limit. For a URL without a duration, the browser may make a second request that lasts at most 5 seconds; after that, `duration` may appear only once the file has fully loaded, and for an endless stream it stays `null`. Passing `duration` avoids the second request.

A `Playback` has an `id` and `afterFinish()`, which resolves with `"ended"` or `"stopped"` and rejects if the playback fails. A looped sound only finishes by being stopped or replaced.

A list with one button per item needs only one player:

```ts
button.onclick = () => player.toggle(item.id);

player.subscribe(({ id, status, progress }) => {
  const active = id === item.id;
  button.textContent = active && status === "playing" ? "Pause" : "Play";
  bar.style.width = `${active ? progress * 100 : 0}%`;
});
```

When a list item is removed, stop its sound without touching another one:

```ts
if (player.id === item.id) player.stop();
```

## Saving and loading recordings

The library does not store anything. `afterFinish()` hands you a `File` that goes straight into a `FormData`, IndexedDB or any storage of yours:

```ts
const startRecording = async () => {
  const recording = await recorder.start();
  recording.afterFinish().then((file) => {
    if (file) void api.save(recording.id, file);
  });
  return recording;
};
```

To play it later, give the player a `load` that finds it by id:

```ts
const file = await recording.afterFinish();
if (file) await storage.set(recording.id, file);

const player = createAudioPlayer({ load: (id) => storage.get(id) });
await player.play(recording.id);
```

To listen to what was just recorded, pass the recording itself:

```ts
await recording.stop();
if (recording.completed) await player.play(recording);
```

## WAV export

```ts
import { toWav } from "@dmytromykhailiuk/audio-kit";

const wav = await toWav(recording, { sampleRate: 16_000 }); // or toWav(blob)
```

`toWav(source, options?)` takes a completed `Recording` or a `Blob` and resolves with a 16-bit PCM `audio/wav` blob with all channels kept. `sampleRate` is a positive integer, 44100 by default. The whole decoded audio is held in memory, so long recordings need a lot of it.

## Errors

```ts
import { AudioKitError } from "@dmytromykhailiuk/audio-kit";

try {
  await recorder.start();
} catch (error) {
  if (error instanceof AudioKitError && error.code === "PERMISSION_DENIED") showMicrophoneHelp();
}
```

`AudioKitError` has a `code` (`AudioKitErrorCode`), a `message` and the original `cause`, when there is one.

| Code | When |
| --- | --- |
| `UNSUPPORTED` | The browser (or the server) lacks the API needed to record, play or convert. |
| `INVALID_OPTION` | A wrong recorder limit or `sampleRate`. |
| `INVALID_STATE` | `start()` during an active recording, or playing or converting a recording that is not completed. |
| `ABORTED` | The start was cancelled by `recorder.stop()`. |
| `PERMISSION_DENIED` | Microphone access was denied. |
| `MICROPHONE_NOT_FOUND` | No microphone matches the request. |
| `MICROPHONE_UNAVAILABLE` | The microphone could not be opened. |
| `RECORDING_FAILED` | The recording could not start, or broke without any data. |
| `LOAD_FAILED` | `load` threw or returned nothing. |
| `PLAYBACK_BLOCKED` | The browser requires a user gesture. The status is `"paused"`: call `resume()` from a click. |
| `PLAYBACK_FAILED` | The audio could not be played. |
| `CONVERSION_FAILED` | The audio could not be converted to WAV. |

`play()`, `toggle()` and `resume()` reject with the error, which also stays in `player.error` until the next action. `recording.stop()`, `recorder.stop()`, `play()`, `toggle()`, `resume()` and `playback.afterFinish()` can be left unawaited without an unhandled rejection; `recorder.start()` and `recording.afterFinish()` cannot. A listener that throws does not affect the others and is reported with `console.error`.

## Browser support

- Recording needs `getUserMedia` and `MediaRecorder` in a secure context (HTTPS or localhost). `isRecordingSupported()` tells whether both are there.
- Generated ids use `crypto.randomUUID()`, which makes Safari 15.4 the minimum unless you pass your own `id`.
- Browsers record different formats. By default the first supported one is used, in this order: `audio/webm;codecs=opus`, `audio/mp4;codecs=mp4a.40.2`, `audio/mp4`, `audio/ogg;codecs=opus`, `audio/webm`. The file extension follows the format (`webm`, `m4a`, `ogg`, ...).
- Not every browser plays every format. If files are shared between browsers, set the `mimeType` order or convert with `toWav()`.
- With `maxSize` set, the audio is recorded in pieces. WAV recorded this way (for example through `audio-recorder-polyfill`) is merged into one valid file, and `status` is `"finishing"` meanwhile. Other formats and WAV in one piece are not affected.
- Browsers allow sound only after a user gesture, so call `play()` from an event handler.
- With `pauseWhenHidden: false`, a hidden tab may delay `maxDuration` by about a second, and iOS turns the microphone off.
- Creating a recorder or a player on the server is safe; `start()`, `play()` and `toWav()` reject with `UNSUPPORTED` there.

## TypeScript

```ts
import type {
  AudioKitErrorCode, AudioPlayer, AudioPlayerOptions, AudioRecorder, AudioRecorderOptions,
  AudioSource, FinishReason, LoadedAudio, PlayOptions, Playback, PlayerStatus, Recording,
  RecordingStatus, StartOptions, ToWavOptions, Unsubscribe,
} from "@dmytromykhailiuk/audio-kit";
```

## Exports

- Functions: `createAudioRecorder`, `createAudioPlayer`, `toWav`, `isRecordingSupported`
- Classes: `AudioKitError`
- Types: `AudioKitErrorCode`, `AudioPlayer`, `AudioPlayerOptions`, `AudioRecorder`, `AudioRecorderOptions`, `AudioSource`, `FinishReason`, `LoadedAudio`, `PlayOptions`, `Playback`, `PlayerStatus`, `Recording`, `RecordingStatus`, `StartOptions`, `ToWavOptions`, `Unsubscribe`

## License

MIT © Dmytro Mykhailiuk

import { vi } from "vitest";

export class FakeTrack extends EventTarget {
  readonly kind = "audio";
  enabled = true;
  readyState: "live" | "ended" = "live";

  stop(): void {
    this.readyState = "ended";
  }

  disconnect(): void {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}

export class FakeMediaStream {
  readonly track = new FakeTrack();

  getTracks(): FakeTrack[] {
    return [this.track];
  }

  getAudioTracks(): FakeTrack[] {
    return [this.track];
  }
}

export type StopMode = "auto" | "manual";

export interface FakeMediaRecorderOptions {
  mimeType?: string;
  audioBitsPerSecond?: number;
}

export class FakeMediaRecorder extends EventTarget {
  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType: string;
  timeslice: number | undefined;
  stopCalls = 0;
  finalData: BlobPart;

  constructor(
    readonly stream: FakeMediaStream,
    readonly options: FakeMediaRecorderOptions,
    private readonly fakes: RecordingFakes,
  ) {
    super();
    this.mimeType = options.mimeType ?? "";
    this.finalData = fakes.finalData;
  }

  start(timeslice?: number): void {
    if (this.fakes.startError) throw this.fakes.startError;
    this.timeslice = timeslice;
    this.state = "recording";
    this.mimeType ||= this.fakes.browserMimeType;
  }

  pause(): void {
    this.assertActive();
    this.state = "paused";
  }

  resume(): void {
    this.assertActive();
    this.state = "recording";
  }

  stop(): void {
    this.assertActive();
    this.stopCalls += 1;
    this.state = "inactive";
    if (this.fakes.clearMimeTypeOnStop) this.mimeType = "";
    if (this.fakes.stopMode === "auto") queueMicrotask(() => this.flush());
  }

  emitData(data: BlobPart): void {
    const blob = new Blob([data], { type: this.mimeType });
    this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: blob }));
  }

  emitStop(): void {
    this.state = "inactive";
    this.dispatchEvent(new Event("stop"));
  }

  emitError(error: unknown): void {
    this.state = "inactive";
    this.dispatchEvent(Object.assign(new Event("error"), { error }));
  }

  flush(): void {
    this.emitData(this.finalData);
    this.emitStop();
  }

  private assertActive(): void {
    if (this.state === "inactive") throw new DOMException("inactive", "InvalidStateError");
  }
}

export type OpenAudioContextState = "suspended" | "interrupted" | "running";

export class FakeAudioContext {
  state: OpenAudioContextState | "closed" = "running";
  signal: readonly number[] = [0];
  private readonly connected = new Set<unknown>();
  readonly source = {
    connect: vi.fn((node: unknown) => {
      this.connected.add(node);
    }),
    disconnect: vi.fn(() => {
      this.connected.clear();
    }),
  };
  readonly resume = vi.fn(() => Promise.resolve());
  readonly close = vi.fn(() => {
    this.state = "closed";
    return Promise.resolve();
  });
  readonly createMediaStreamSource = vi.fn((_stream: unknown) => this.source);

  set amplitude(value: number) {
    this.signal = [value];
  }

  createAnalyser() {
    const analyser = {
      fftSize: 2048,
      getFloatTimeDomainData: (samples: Float32Array) => {
        const signal = this.connected.has(analyser) ? this.signal : [0];
        for (let index = 0; index < samples.length; index++) {
          samples[index] = signal[index % signal.length] ?? 0;
        }
      },
    };
    return analyser;
  }
}

export interface MicrophoneRequest {
  readonly constraints: MediaStreamConstraints;
  readonly stream: FakeMediaStream;
  grant(): void;
  deny(error: unknown): void;
}

export interface RecordingFakes {
  autoGrant: boolean;
  stopMode: StopMode;
  finalData: BlobPart;
  supportedTypes: readonly string[];
  browserMimeType: string;
  clearMimeTypeOnStop: boolean;
  constructorError: unknown;
  startError: unknown;
  audioContextError: unknown;
  audioSourceError: unknown;
  audioContextState: OpenAudioContextState;
  readonly requests: MicrophoneRequest[];
  readonly recorders: FakeMediaRecorder[];
  readonly contexts: FakeAudioContext[];
  readonly recorder: FakeMediaRecorder;
  readonly track: FakeTrack;
  readonly context: FakeAudioContext;
  setHidden(hidden: boolean): void;
  restore(): void;
}

const replace = (
  target: object,
  key: string,
  descriptor: { value: unknown } | { get: () => unknown },
): (() => void) => {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  return () => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  };
};

const last = <T>(items: readonly T[], name: string): T => {
  const item = items[items.length - 1];
  if (item === undefined) throw new Error(`No ${name} was created`);
  return item;
};

export const installRecordingFakes = (): RecordingFakes => {
  const requests: MicrophoneRequest[] = [];
  const recorders: FakeMediaRecorder[] = [];
  const contexts: FakeAudioContext[] = [];
  const undo: (() => void)[] = [];

  const fakes: RecordingFakes = {
    autoGrant: true,
    stopMode: "auto",
    finalData: "audio-bytes",
    supportedTypes: ["audio/webm;codecs=opus", "audio/webm"],
    browserMimeType: "audio/webm;codecs=opus",
    clearMimeTypeOnStop: false,
    constructorError: undefined,
    startError: undefined,
    audioContextError: undefined,
    audioSourceError: undefined,
    audioContextState: "running",
    requests,
    recorders,
    contexts,
    get recorder() {
      return last(recorders, "MediaRecorder");
    },
    get track() {
      return last(recorders, "MediaRecorder").stream.track;
    },
    get context() {
      return last(contexts, "AudioContext");
    },
    setHidden: (hidden) => {
      visibility = hidden ? "hidden" : "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    restore: () => {
      for (const step of undo.splice(0).reverse()) step();
    },
  };

  let visibility: DocumentVisibilityState = "visible";

  const getUserMedia = (constraints: MediaStreamConstraints): Promise<FakeMediaStream> =>
    new Promise((resolve, reject) => {
      const stream = new FakeMediaStream();
      const request: MicrophoneRequest = {
        constraints,
        stream,
        grant: () => resolve(stream),
        deny: reject,
      };
      requests.push(request);
      if (fakes.autoGrant) request.grant();
    });

  class InstalledMediaRecorder extends FakeMediaRecorder {
    static isTypeSupported(type: string): boolean {
      return fakes.supportedTypes.includes(type);
    }

    constructor(stream: FakeMediaStream, options: FakeMediaRecorderOptions = {}) {
      if (fakes.constructorError) throw fakes.constructorError;
      super(stream, options, fakes);
      recorders.push(this);
    }
  }

  class InstalledAudioContext extends FakeAudioContext {
    constructor() {
      super();
      if (fakes.audioContextError) throw fakes.audioContextError;
      this.state = fakes.audioContextState;
      if (fakes.audioSourceError) {
        this.createMediaStreamSource.mockImplementation(() => {
          throw fakes.audioSourceError;
        });
      }
      contexts.push(this);
    }
  }

  undo.push(
    replace(navigator, "mediaDevices", { value: { getUserMedia } }),
    replace(globalThis, "MediaRecorder", { value: InstalledMediaRecorder }),
    replace(globalThis, "AudioContext", { value: InstalledAudioContext }),
    replace(document, "visibilityState", { get: () => visibility }),
  );

  return fakes;
};

export const useFakeClock = (): void => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
};

export const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export const collectUnhandledRejections = async (
  action: () => void | Promise<void>,
): Promise<unknown[]> => {
  const original = process.listeners("unhandledRejection");
  const reasons: unknown[] = [];
  const collect = (reason: unknown): void => {
    reasons.push(reason);
  };
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", collect);
  try {
    await action();
    await settle();
    await settle();
  } finally {
    process.off("unhandledRejection", collect);
    for (const listener of original) process.on("unhandledRejection", listener);
  }
  return reasons;
};

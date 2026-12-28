import type { Recording } from "../../src/types";

interface PendingPlay {
  resolve(): void;
  reject(error: unknown): void;
}

export interface FakeAudioElement extends EventTarget {
  src: string;
  loop: boolean;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
  readonly error: { code: number; message: string } | null;
  readonly currentTimeAssignments: number[];
  readonly playCalls: number;
  readonly loadCalls: number;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  setDuration(duration: number): void;
  setDurationSilently(duration: number): void;
  loadMetadata(duration: number): void;
  startSound(): void;
  advanceTo(seconds: number): void;
  completeSeek(): void;
  reachEnd(): void;
  breakDown(): void;
  countListeners(): number;
}

export interface AudioElementFakes {
  readonly elements: readonly FakeAudioElement[];
  readonly element: FakeAudioElement;
  readonly blobs: ReadonlyMap<string, Blob>;
  readonly activeUrls: ReadonlySet<string>;
  playFailure: unknown;
  restore(): void;
}

const replaceProperty = (target: object, name: string, value: unknown): (() => void) => {
  const original = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
  return () => {
    if (original) Object.defineProperty(target, name, original);
    else Reflect.deleteProperty(target, name);
  };
};

export const installAudioElement = (): AudioElementFakes => {
  const elements: FakeAudioElement[] = [];
  const blobs = new Map<string, Blob>();
  const activeUrls = new Set<string>();

  class FakeAudio extends EventTarget implements FakeAudioElement {
    loop = false;
    duration = Number.NaN;
    paused = true;
    seeking = false;
    readyState = 0;
    error: { code: number; message: string } | null = null;
    playCalls = 0;
    loadCalls = 0;
    readonly currentTimeAssignments: number[] = [];
    private source = "";
    private time = 0;
    private generation = 0;
    private pending: PendingPlay[] = [];
    private readonly registered = new Set<string>();
    private readonly keys = new Map<unknown, number>();

    constructor() {
      super();
      elements.push(this);
    }

    get src(): string {
      return this.source;
    }

    set src(value: string) {
      this.source = value;
      this.reset();
    }

    get currentTime(): number {
      return this.time;
    }

    set currentTime(value: number) {
      this.currentTimeAssignments.push(value);
      this.time = Number.isFinite(this.duration) ? Math.min(value, this.duration) : value;
      this.seeking = true;
    }

    get ended(): boolean {
      return this.readyState > 0 && !this.loop && this.time >= this.duration;
    }

    play(): Promise<void> {
      this.playCalls++;
      if (fakes.playFailure) return Promise.reject(fakes.playFailure);
      if (this.ended) this.time = 0;
      if (this.paused) {
        this.paused = false;
        this.queue("play");
      }
      return new Promise((resolve, reject) => {
        this.pending.push({ resolve, reject });
      });
    }

    pause(): void {
      if (this.paused) return;
      this.paused = true;
      this.queue("timeupdate");
      this.queue("pause");
      this.rejectPending("AbortError");
    }

    load(): void {
      this.loadCalls++;
      this.reset();
    }

    removeAttribute(name: string): void {
      if (name === "src") this.source = "";
    }

    override addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void {
      super.addEventListener(...args);
      this.registered.add(this.keyOf(args[0], args[1]));
    }

    override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>): void {
      super.removeEventListener(...args);
      this.registered.delete(this.keyOf(args[0], args[1]));
    }

    countListeners(): number {
      return this.registered.size;
    }

    setDuration(duration: number): void {
      this.setDurationSilently(duration);
      this.emit("durationchange");
    }

    setDurationSilently(duration: number): void {
      this.duration = duration;
      if (Number.isFinite(duration)) this.time = Math.min(this.time, duration);
    }

    loadMetadata(duration: number): void {
      this.readyState = 4;
      this.setDuration(duration);
      this.emit("loadedmetadata");
    }

    startSound(): void {
      for (const { resolve } of this.pending.splice(0)) resolve();
      this.emit("playing");
    }

    advanceTo(seconds: number): void {
      this.time = seconds;
      this.emit("timeupdate");
    }

    completeSeek(): void {
      this.seeking = false;
      this.emit("seeked");
    }

    reachEnd(): void {
      if (!Number.isFinite(this.duration)) this.setDuration(this.time);
      this.advanceTo(this.duration);
      if (!this.paused) {
        this.paused = true;
        this.emit("pause");
        this.rejectPending("AbortError");
      }
      this.emit("ended");
    }

    breakDown(): void {
      this.error = { code: 4, message: "broken" };
      this.rejectPending("NotSupportedError");
      this.emit("error");
    }

    private keyOf(type: string, listener: unknown): string {
      if (!this.keys.has(listener)) this.keys.set(listener, this.keys.size);
      return `${type}:${this.keys.get(listener)}`;
    }

    private emit(type: string): void {
      this.dispatchEvent(new Event(type));
    }

    private queue(type: string): void {
      const { generation } = this;
      queueMicrotask(() => {
        if (generation === this.generation) this.emit(type);
      });
    }

    private rejectPending(name: string): void {
      for (const { reject } of this.pending.splice(0)) reject(new DOMException(name, name));
    }

    private reset(): void {
      this.generation++;
      this.paused = true;
      this.seeking = false;
      this.readyState = 0;
      this.duration = Number.NaN;
      this.time = 0;
      this.error = null;
      this.rejectPending("AbortError");
    }
  }

  const restores = [
    replaceProperty(globalThis, "Audio", FakeAudio),
    replaceProperty(URL, "createObjectURL", (blob: Blob) => {
      const url = `blob:fake/${blobs.size + 1}`;
      blobs.set(url, blob);
      activeUrls.add(url);
      return url;
    }),
    replaceProperty(URL, "revokeObjectURL", (url: string) => {
      activeUrls.delete(url);
    }),
  ];

  const fakes: AudioElementFakes = {
    elements,
    get element() {
      const last = elements[elements.length - 1];
      if (!last) throw new Error("No Audio element was created");
      return last;
    },
    blobs,
    activeUrls,
    playFailure: null,
    restore: () => {
      for (const restore of restores) restore();
    },
  };

  return fakes;
};

export const createRecording = (overrides: Partial<Recording> = {}): Recording => ({
  id: "rec-1",
  status: "completed",
  duration: 4,
  muted: false,
  level: 0,
  completed: true,
  file: new File(["sound"], "rec-1.webm", { type: "audio/webm" }),
  finishReason: "stopped",
  pause: () => {},
  resume: () => {},
  mute: () => {},
  unmute: () => {},
  stop: async () => null,
  cancel: () => {},
  afterFinish: async () => null,
  subscribe: () => () => {},
  ...overrides,
});

export const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

import { AudioKitError } from "./errors";
import { createListeners } from "./listeners";
import type {
  AudioPlayer,
  AudioPlayerOptions,
  AudioSource,
  LoadedAudio,
  PlayOptions,
  Playback,
  PlayerStatus,
  Recording,
} from "./types";

const DURATION_TIMEOUT_MS = 1000;
const PAST_ANY_END = Number.MAX_SAFE_INTEGER;

type FinishResult = "ended" | "stopped";

type Phase = "fetching" | "metadata" | "measuring" | "rewinding" | "starting" | "active";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

interface Session {
  readonly source: AudioSource;
  readonly element: HTMLAudioElement;
  readonly loop: boolean;
  readonly knownDuration: number | null;
  readonly playback: Playback;
  readonly started: Deferred<Playback>;
  readonly finished: Deferred<FinishResult>;
  phase: Phase;
  objectUrl: string | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  failure: AudioKitError | null;
}

interface PlayerState {
  readonly status: PlayerStatus;
  readonly id: string | null;
  readonly currentTime: number;
  readonly duration: number | null;
  readonly error: AudioKitError | null;
}

const IDLE: PlayerState = {
  status: "idle",
  id: null,
  currentTime: 0,
  duration: null,
  error: null,
};

const handled = <T>(promise: Promise<T>): Promise<T> => {
  promise.catch(() => {});
  return promise;
};

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise: handled(promise), resolve, reject };
};

const isRecording = (source: AudioSource): source is Recording =>
  typeof source === "object" && "afterFinish" in source;

const getId = (source: AudioSource, options: PlayOptions): string | null => {
  if (options.id !== undefined) return options.id;
  if (typeof source === "string") return source;
  return isRecording(source) ? source.id : null;
};

const isUsableDuration = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

const getKnownDuration = (source: AudioSource, options: PlayOptions): number | null => {
  if (isUsableDuration(options.duration)) return options.duration;
  return isRecording(source) && isUsableDuration(source.duration) ? source.duration : null;
};

const getErrorName = (error: unknown): unknown => (error as { name?: unknown } | null)?.name;

const playbackFailed = (cause: unknown): AudioKitError =>
  new AudioKitError("PLAYBACK_FAILED", "The audio could not be played.", { cause });

const callPlay = (element: HTMLAudioElement): Promise<void> => {
  try {
    return Promise.resolve(element.play());
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Creates a player. It plays one sound at a time and can be reused for any number of sources. */
export const createAudioPlayer = (playerOptions: AudioPlayerOptions = {}): AudioPlayer => {
  const { load } = playerOptions;
  let audio: HTMLAudioElement | null = null;
  let current: Session | null = null;
  let state = IDLE;

  const setState = (next: PlayerState): void => {
    state = next;
    listeners.notify();
  };

  const update = (patch: Partial<PlayerState>): void => {
    const keys = Object.keys(patch) as (keyof PlayerState)[];
    if (keys.some((key) => patch[key] !== state[key])) setState({ ...state, ...patch });
  };

  const release = (session: Session): void => {
    const { element, objectUrl } = session;
    current = null;
    clearTimeout(session.timer);
    for (const [type, handler] of handlers) element.removeEventListener(type, handler);
    element.pause();
    element.removeAttribute("src");
    element.load();
    if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
  };

  const settle = (session: Session, result: FinishResult): void => {
    session.started.resolve(session.playback);
    session.finished.resolve(result);
  };

  const finish = (session: Session, result: FinishResult): void => {
    release(session);
    setState(IDLE);
    settle(session, result);
  };

  const fail = (session: Session, error: AudioKitError): void => {
    session.failure = error;
    release(session);
    setState({ ...IDLE, status: "error", id: session.playback.id, error });
    session.started.reject(error);
    session.finished.reject(error);
  };

  const requestPlay = async (session: Session): Promise<void> => {
    try {
      await callPlay(session.element);
    } catch (cause) {
      if (session.failure) throw session.failure;
      if (session !== current || getErrorName(cause) === "AbortError") return;
      if (getErrorName(cause) === "NotAllowedError") {
        const blocked = new AudioKitError(
          "PLAYBACK_BLOCKED",
          "The browser blocked the playback. Call resume() from a user gesture.",
          { cause },
        );
        session.phase = "active";
        update({ status: "paused", error: blocked });
        throw blocked;
      }
      const failure = playbackFailed(cause);
      fail(session, failure);
      throw failure;
    }
  };

  const start = (session: Session): void => {
    const { element } = session;
    clearTimeout(session.timer);
    session.phase = "starting";
    element.loop = session.loop;
    requestPlay(session).then(() => {
      if (session !== current) return;
      session.phase = "active";
      update({
        status: element.paused && !element.ended ? "paused" : "playing",
        currentTime: element.currentTime,
      });
      session.started.resolve(session.playback);
    }, session.started.reject);
  };

  const measureDuration = (session: Session): void => {
    const { element } = session;
    session.phase = "measuring";
    session.timer = setTimeout(() => {
      if (session.phase === "measuring") element.currentTime = 0;
      start(session);
    }, DURATION_TIMEOUT_MS);
    element.currentTime = PAST_ANY_END;
  };

  const setSource = (session: Session, data: Blob | string): void => {
    if (typeof data !== "string") session.objectUrl = URL.createObjectURL(data);
    session.element.src = session.objectUrl ?? (data as string);
  };

  const open = (session: Session, data: Blob | string, playNow: boolean): void => {
    try {
      setSource(session, data);
    } catch (cause) {
      fail(session, playbackFailed(cause));
      return;
    }
    if (playNow) {
      start(session);
    } else {
      session.phase = "metadata";
      session.element.load();
    }
  };

  const fetchAudio = async (
    session: Session,
    id: string,
    find: NonNullable<AudioPlayerOptions["load"]>,
  ): Promise<void> => {
    let data: LoadedAudio;
    let cause: unknown;
    try {
      data = await find(id);
    } catch (error) {
      cause = error;
    }
    if (session !== current) return;
    if (data) {
      open(session, data, false);
    } else {
      const message = `The audio "${id}" could not be loaded.`;
      fail(session, new AudioKitError("LOAD_FAILED", message, { cause }));
    }
  };

  const on =
    (handler: (session: Session, element: HTMLAudioElement) => void): (() => void) =>
    () => {
      if (current) handler(current, current.element);
    };

  const handlers: readonly (readonly [string, () => void])[] = [
    [
      "loadedmetadata",
      on((session, element) => {
        if (session.phase !== "metadata" || element.readyState < 1) return;
        if (Number.isFinite(element.duration)) {
          start(session);
          update({ duration: element.duration });
        } else if (session.knownDuration !== null) {
          start(session);
        } else {
          measureDuration(session);
        }
      }),
    ],
    [
      "durationchange",
      on((session, element) => {
        if (!Number.isFinite(element.duration)) return;
        if (session.phase === "measuring") {
          session.phase = "rewinding";
          element.currentTime = 0;
        }
        update({ duration: element.duration });
      }),
    ],
    [
      "seeked",
      on((session, element) => {
        if (session.phase === "rewinding" && !element.seeking) start(session);
      }),
    ],
    [
      "timeupdate",
      on((session, element) => {
        if (session.phase === "active") update({ currentTime: element.currentTime });
      }),
    ],
    [
      "play",
      on((_, element) => {
        if (state.status !== "paused" || element.paused) return;
        update({ status: "playing", currentTime: element.currentTime, error: null });
      }),
    ],
    [
      "pause",
      on((_, element) => {
        if (state.status !== "playing" || !element.paused || element.ended) return;
        update({ status: "paused", currentTime: element.currentTime });
      }),
    ],
    [
      "ended",
      on((session, element) => {
        const isPlaying = session.phase === "starting" || state.status === "playing";
        if (isPlaying && element.ended) finish(session, "ended");
      }),
    ],
    [
      "error",
      on((session, element) => {
        if (element.error) fail(session, playbackFailed(element.error));
      }),
    ],
  ];

  const createSession = (
    source: AudioSource,
    options: PlayOptions,
    element: HTMLAudioElement,
  ): Session => {
    const finished = createDeferred<FinishResult>();
    return {
      source,
      element,
      loop: options.loop ?? false,
      knownDuration: getKnownDuration(source, options),
      playback: { id: getId(source, options), afterFinish: () => finished.promise },
      started: createDeferred(),
      finished,
      phase: "fetching",
      objectUrl: null,
      timer: undefined,
      failure: null,
    };
  };

  const getRefusal = (source: AudioSource): AudioKitError | null => {
    if (typeof Audio === "undefined") {
      return new AudioKitError("UNSUPPORTED", "Audio playback is not available here.");
    }
    if (isRecording(source) && !source.completed) {
      return new AudioKitError("INVALID_STATE", "The recording is not completed yet.");
    }
    return null;
  };

  const play = (source: AudioSource, options: PlayOptions = {}): Promise<Playback> => {
    const previous = current;
    if (previous) {
      release(previous);
      settle(previous, "stopped");
    }

    const refusal = getRefusal(source);
    if (refusal) {
      setState({ ...IDLE, status: "error", id: getId(source, options), error: refusal });
      return handled(Promise.reject(refusal));
    }

    audio ??= new Audio();
    const element = audio;
    const session = createSession(source, options, element);
    const { knownDuration, playback, started } = session;
    current = session;
    state = { ...IDLE, status: "loading", id: playback.id, duration: knownDuration };
    element.loop = false;
    for (const [type, handler] of handlers) element.addEventListener(type, handler);

    if (typeof source === "string" && load) {
      element.load();
      listeners.notify();
      if (session === current) fetchAudio(session, source, load);
    } else {
      const data = isRecording(source) ? (source.file as File) : source;
      open(session, data, knownDuration !== null);
      if (session === current) listeners.notify();
    }
    return started.promise;
  };

  const stop = (): void => {
    if (current) finish(current, "stopped");
    else if (state !== IDLE) setState(IDLE);
  };

  const pause = (): void => {
    if (state.status === "loading") {
      stop();
    } else if (current && state.status === "playing") {
      const { element } = current;
      element.pause();
      update({ status: "paused", currentTime: element.currentTime });
    }
  };

  const resumeSession = async (session: Session): Promise<void> => {
    const { element } = session;
    const request = requestPlay(session);
    update({ status: element.paused ? "paused" : "playing", error: null });
    await request;
    if (session === current && state.status === "paused" && !element.paused) {
      update({ status: "playing", error: null });
    }
  };

  const resume = (): Promise<void> =>
    current && state.status === "paused" ? handled(resumeSession(current)) : Promise.resolve();

  const isCurrentSource = (source: AudioSource, options: PlayOptions): boolean => {
    if (!current) return false;
    const id = getId(source, options);
    return id === null ? source === current.source : id === current.playback.id;
  };

  const toggle = (source: AudioSource, options: PlayOptions = {}): Promise<void> => {
    if (!isCurrentSource(source, options)) {
      return handled(play(source, options).then(() => {}));
    }
    if (state.status === "paused") return resume();
    pause();
    return Promise.resolve();
  };

  const seek = (seconds: number): void => {
    if (!current || (state.status !== "playing" && state.status !== "paused")) return;
    const target = Math.max(0, Math.min(seconds, state.duration ?? Number.POSITIVE_INFINITY));
    if (!Number.isFinite(target)) return;
    current.element.currentTime = target;
    update({ currentTime: target });
  };

  const player: AudioPlayer = {
    get status() {
      return state.status;
    },
    get id() {
      return state.id;
    },
    get currentTime() {
      return state.currentTime;
    },
    get duration() {
      return state.duration;
    },
    get progress() {
      return state.duration ? Math.min(1, state.currentTime / state.duration) : 0;
    },
    get error() {
      return state.error;
    },
    play,
    toggle,
    pause,
    resume,
    seek,
    stop,
    subscribe: (listener) => listeners.add(listener),
  };

  const listeners = createListeners<AudioPlayer>(() => player);

  return player;
};

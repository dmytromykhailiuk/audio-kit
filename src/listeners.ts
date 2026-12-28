import type { Unsubscribe } from "./types";

export interface Listeners<T> {
  add(listener: (value: T) => void): Unsubscribe;
  notify(): void;
  clear(): void;
}

const report = (error: unknown): void => {
  console.error("[audio-kit] A listener failed:", error);
};

export const createListeners = <T>(read: () => T): Listeners<T> => {
  const entries = new Set<{ listener: (value: T) => void }>();
  let round = 0;

  const call = (listener: (value: T) => unknown, value: T): void => {
    try {
      const result = listener(value);
      if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") {
        (result as PromiseLike<unknown>).then(undefined, report);
      }
    } catch (error) {
      report(error);
    }
  };

  return {
    add: (listener) => {
      const entry = { listener };
      entries.add(entry);
      call(listener, read());
      return () => {
        entries.delete(entry);
      };
    },
    notify: () => {
      const current = ++round;
      const value = read();
      for (const entry of [...entries]) {
        if (current !== round) return;
        if (entries.has(entry)) call(entry.listener, value);
      }
    },
    clear: () => {
      entries.clear();
    },
  };
};

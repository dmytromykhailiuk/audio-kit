import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createListeners } from "../src/listeners";

const setup = () => {
  const state = { value: 1 };
  return { state, listeners: createListeners(() => state.value) };
};

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("add", () => {
  it("calls the listener immediately with the current value, without calling the others", () => {
    const { state, listeners } = setup();
    const first = vi.fn();
    listeners.add(first);
    state.value = 2;
    const second = vi.fn();
    listeners.add(second);

    expect(first.mock.calls).toEqual([[1]]);
    expect(second.mock.calls).toEqual([[2]]);
  });

  it("treats one function added twice as two independent subscriptions", () => {
    const { listeners } = setup();
    const listener = vi.fn();
    const unsubscribeFirst = listeners.add(listener);
    listeners.add(listener);
    listener.mockClear();

    listeners.notify();
    expect(listener).toHaveBeenCalledTimes(2);

    listener.mockClear();
    unsubscribeFirst();
    listeners.notify();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ignores a repeated unsubscribe", () => {
    const { listeners } = setup();
    const listener = vi.fn();
    const unsubscribe = listeners.add(listener);
    listeners.add(listener);

    unsubscribe();
    unsubscribe();
    listener.mockClear();
    listeners.notify();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("notify", () => {
  it("delivers the value read at the time of the notification", () => {
    const { state, listeners } = setup();
    const listener = vi.fn();
    listeners.add(listener);

    state.value = 7;
    listeners.notify();

    expect(listener).toHaveBeenLastCalledWith(7);
  });

  it("isolates a throwing listener, both on add and on notify", () => {
    const { listeners } = setup();
    const failure = new Error("boom");
    const next = vi.fn();

    expect(() =>
      listeners.add(() => {
        throw failure;
      }),
    ).not.toThrow();
    listeners.add(next);
    next.mockClear();
    consoleError.mockClear();

    expect(() => listeners.notify()).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(expect.stringMatching(/^\[audio-kit\]/), failure);
  });

  it("reports a listener that returns a rejected promise", async () => {
    const { listeners } = setup();
    const failure = new Error("async boom");
    const next = vi.fn();
    listeners.add(() => Promise.reject(failure));
    listeners.add(next);
    await Promise.resolve();
    next.mockClear();
    consoleError.mockClear();

    listeners.notify();
    await Promise.resolve();

    expect(next).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(expect.stringMatching(/^\[audio-kit\]/), failure);
  });

  it("skips a listener that was unsubscribed earlier in the same round", () => {
    const { listeners } = setup();
    let unsubscribeSecond = () => {};
    let armed = false;
    listeners.add(() => {
      if (armed) unsubscribeSecond();
    });
    const second = vi.fn();
    unsubscribeSecond = listeners.add(second);
    second.mockClear();

    armed = true;
    listeners.notify();

    expect(second).not.toHaveBeenCalled();
  });

  it("gives a listener added during a round only the immediate call", () => {
    const { listeners } = setup();
    const added = vi.fn();
    let armed = false;
    listeners.add(() => {
      if (!armed) return;
      armed = false;
      listeners.add(added);
    });

    armed = true;
    listeners.notify();

    expect(added).toHaveBeenCalledTimes(1);
  });

  it("delivers a nested notification to everyone and ends the outer round", () => {
    const { state, listeners } = setup();
    const first: number[] = [];
    const second: number[] = [];
    listeners.add((value) => {
      first.push(value);
      if (value === 2) {
        state.value = 3;
        listeners.notify();
      }
    });
    listeners.add((value) => second.push(value));

    state.value = 2;
    listeners.notify();

    expect(first).toEqual([1, 2, 3]);
    expect(second).toEqual([1, 3]);
  });
});

describe("clear", () => {
  it("removes every subscription", () => {
    const { listeners } = setup();
    const listener = vi.fn();
    const unsubscribe = listeners.add(listener);
    listener.mockClear();

    listeners.clear();
    listeners.notify();

    expect(listener).not.toHaveBeenCalled();
    expect(unsubscribe).not.toThrow();
  });

  it("stops the current round when called from a listener", () => {
    const { listeners } = setup();
    let armed = false;
    listeners.add(() => {
      if (armed) listeners.clear();
    });
    const second = vi.fn();
    listeners.add(second);
    second.mockClear();

    armed = true;
    listeners.notify();

    expect(second).not.toHaveBeenCalled();
  });
});

describe("methods", () => {
  it("work when destructured", () => {
    const { listeners } = setup();
    const { add, notify, clear } = listeners;
    const listener = vi.fn();

    add(listener);
    notify();
    clear();
    notify();

    expect(listener).toHaveBeenCalledTimes(2);
  });
});

import { describe, expect, it } from "vitest";
import { AudioKitError } from "../src/errors";

describe("AudioKitError", () => {
  it("is an Error with a name, a code and a message", () => {
    const error = new AudioKitError("PERMISSION_DENIED", "Microphone access was denied");

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AudioKitError);
    expect(error.name).toBe("AudioKitError");
    expect(error.code).toBe("PERMISSION_DENIED");
    expect(error.message).toBe("Microphone access was denied");
    expect(error.cause).toBeUndefined();
  });

  it("keeps the original cause", () => {
    const cause = new TypeError("original");

    expect(new AudioKitError("LOAD_FAILED", "Could not load", { cause }).cause).toBe(cause);
  });
});

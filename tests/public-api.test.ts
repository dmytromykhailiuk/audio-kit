import { describe, expect, it } from "vitest";
import * as api from "../src/index";

describe("public API", () => {
  it("exports exactly the documented values", () => {
    expect(Object.keys(api).sort()).toEqual([
      "AudioKitError",
      "createAudioPlayer",
      "createAudioRecorder",
      "isRecordingSupported",
      "toWav",
    ]);
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getExtension, selectMimeType } from "../src/mime";
import { type RecordingFakes, installRecordingFakes } from "./helpers/recording";

let fakes: RecordingFakes;

beforeEach(() => {
  fakes = installRecordingFakes();
});

afterEach(() => {
  fakes.restore();
});

describe("selectMimeType", () => {
  it("follows the default order of formats", () => {
    const order = [
      "audio/webm;codecs=opus",
      "audio/mp4;codecs=mp4a.40.2",
      "audio/mp4",
      "audio/ogg;codecs=opus",
      "audio/webm",
    ];

    for (const [index, expected] of order.entries()) {
      fakes.supportedTypes = order.slice(index).reverse();
      expect(selectMimeType()).toBe(expected);
    }
  });

  it("uses the order given by the caller", () => {
    fakes.supportedTypes = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"];

    expect(selectMimeType(["audio/wav", "audio/mp4", "audio/ogg"])).toBe("audio/mp4");
    expect(selectMimeType("audio/ogg")).toBe("audio/ogg");
  });

  it("leaves the choice to the browser when nothing is supported", () => {
    fakes.supportedTypes = ["audio/webm"];

    expect(selectMimeType("audio/wav")).toBeUndefined();
  });
});

describe("getExtension", () => {
  it.each([
    ["audio/webm;codecs=opus", "webm"],
    ["audio/mp4", "m4a"],
    ["audio/mp4; codecs=mp4a.40.2", "m4a"],
    ["audio/ogg;codecs=opus", "ogg"],
    ["audio/wav", "wav"],
    ["audio/aac", "aac"],
    ["audio/mpeg", "mp3"],
    ["AUDIO/MP4", "m4a"],
    ["audio/unknown", "webm"],
    ["", "webm"],
  ])("maps %j to %s", (type, extension) => {
    expect(getExtension(type)).toBe(extension);
  });
});

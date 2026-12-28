import {
  AudioKitError,
  type Recording,
  createAudioPlayer,
  createAudioRecorder,
  isRecordingSupported,
  toWav,
} from "../src/index";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
const input = (id: string) => $<HTMLInputElement>(id);
const on = (id: string, fn: () => void) => $(id).addEventListener("click", fn);

const logEl = $("log");
const log = (key: string, message: string) => {
  const line = document.createElement("div");
  const time = document.createElement("span");
  time.className = "t";
  time.textContent = new Date().toLocaleTimeString();
  const kind = document.createElement("span");
  kind.className = "k";
  kind.textContent = key;
  line.append(time, kind, message);
  logEl.prepend(line);
};

const describe = (error: unknown) =>
  error instanceof AudioKitError ? `${error.code}: ${error.message}` : String(error);

const report = (target: string, key: string) => (error: unknown) => {
  $(target).textContent = describe(error);
  log(key, describe(error));
};

const setBadge = (id: string, text: string, tone?: "on" | "off") => {
  const badge = $(id);
  badge.textContent = text;
  badge.classList.toggle("on", tone === "on");
  badge.classList.toggle("off", tone === "off");
};

const readNumber = (id: string) => {
  const raw = input(id).value.trim();
  return raw === "" ? undefined : Number(raw);
};

const recorder = createAudioRecorder();
const saved = new Map<string, { recording: Recording; file: File }>();
const player = createAudioPlayer({ load: (id) => saved.get(id)?.file });

let current: Recording | null = null;
let starting = false;
let nextNumber = 1;

const renderRecording = () => {
  const status = current?.status;
  const active = status === "recording" || status === "paused";
  const level = current?.level ?? 0;

  if (starting) setBadge("recording-badge", "starting");
  else {
    const tone = status === "recording" ? "on" : status === "failed" ? "off" : undefined;
    setBadge("recording-badge", status ?? "idle", tone);
  }
  if (current) {
    $("recording-value").textContent = [
      `id            ${current.id}`,
      `status        ${current.status}`,
      `duration      ${current.duration.toFixed(2)} s`,
      `muted         ${current.muted}`,
      `level         ${level.toFixed(2)}`,
      `finishReason  ${current.finishReason}`,
      `file          ${current.file ? `${current.file.name} (${current.file.size} bytes)` : null}`,
    ].join("\n");
  }
  $("level-bar").style.width = `${level * 100}%`;
  $("level").setAttribute("aria-valuenow", level.toFixed(2));

  button("record-start").disabled = starting || recorder.recording !== null;
  button("record-pause").disabled = status !== "recording";
  button("record-resume").disabled = status !== "paused";
  button("record-mute").disabled = !active || current?.muted === true;
  button("record-unmute").disabled = !active || current?.muted !== true;
  button("record-stop").disabled = !starting && !active;
  button("record-cancel").disabled = !starting && !active && status !== "finishing";
};

const renderPlayer = () => {
  const { status, id, currentTime, duration, progress, error } = player;
  const tone = status === "playing" ? "on" : status === "error" ? "off" : undefined;
  setBadge("player-badge", status, tone);
  $("player-value").textContent = [
    `id        ${id}`,
    `time      ${currentTime.toFixed(2)} s / ${duration === null ? "?" : `${duration.toFixed(2)} s`}`,
    `progress  ${Math.round(progress * 100)}%`,
  ].join("\n");
  $("player-error").textContent = error ? describe(error) : "";

  const seek = input("seek");
  const started = status === "playing" || status === "paused";
  seek.max = String(duration ?? 1);
  seek.value = String(duration === null ? 0 : currentTime);
  seek.disabled = !started || duration === null;

  button("player-pause").disabled = status !== "playing" && status !== "loading";
  button("player-resume").disabled = status !== "paused";
  button("player-stop").disabled = status === "idle";

  for (const item of $("recordings").children) {
    const itemId = (item as HTMLElement).dataset.id as string;
    const activeItem = id === itemId;
    item.classList.toggle("active", activeItem);
    $(`toggle-${itemId}`).textContent = activeItem && status === "playing" ? "pause" : "play by id";
  }
};

const playOptions = () => ({ loop: input("player-loop").checked });

const toggleById = (id: string) => {
  log("player", `toggle("${id}")`);
  player.toggle(id, playOptions()).catch(report("player-error", "player"));
};

const playRecording = async (recording: Recording) => {
  log("player", `play(Recording ${recording.id})`);
  try {
    const playback = await player.play(recording, playOptions());
    const result = await playback.afterFinish();
    log("player", `${playback.id} finished: ${result}`);
  } catch (error) {
    report("player-error", "player")(error);
  }
};

const addItem = (recording: Recording, file: File) => {
  const { id } = recording;
  saved.set(id, { recording, file });

  const item = document.createElement("li");
  item.id = `item-${id}`;
  item.dataset.id = id;
  const info = document.createElement("span");
  info.textContent = `${file.name} · ${recording.duration.toFixed(2)} s · ${file.size} bytes · ${file.type} · ${recording.finishReason}`;
  const byId = document.createElement("button");
  byId.id = `toggle-${id}`;
  byId.addEventListener("click", () => toggleById(id));
  const asObject = document.createElement("button");
  asObject.id = `play-recording-${id}`;
  asObject.textContent = "play Recording";
  asObject.addEventListener("click", () => playRecording(recording));
  item.append(info, byId, asObject);
  $("recordings").prepend(item);

  const select = $<HTMLSelectElement>("wav-source");
  select.add(new Option(file.name, id), 0);
  select.value = id;
  button("wav-convert").disabled = false;
  $("recordings-count").textContent = String(saved.size);
  renderPlayer();
};

const save = async (recording: Recording) => {
  try {
    const file = await recording.afterFinish();
    if (!file) return log("recorder", `${recording.id} ${recording.status}, nothing to save`);
    addItem(recording, file);
    log("recorder", `${recording.id} saved (${recording.finishReason}, ${file.size} bytes)`);
  } catch (error) {
    report("recording-error", "recorder")(error);
  }
};

recorder.subscribe((recording) => {
  if (!recording) return;
  current = recording;
  starting = false;
  nextNumber++;
  log("recorder", `${recording.id} started`);
  recording.subscribe(renderRecording);
  save(recording);
});

on("record-start", async () => {
  $("recording-error").textContent = "";
  starting = true;
  renderRecording();
  try {
    await recorder.start({
      id: `rec-${nextNumber}`,
      maxDuration: readNumber("max-duration"),
      maxSize: readNumber("max-size"),
    });
  } catch (error) {
    report("recording-error", "recorder")(error);
  }
  starting = false;
  renderRecording();
});
on("record-pause", () => current?.pause());
on("record-resume", () => current?.resume());
on("record-mute", () => current?.mute());
on("record-unmute", () => current?.unmute());
on("record-stop", () => {
  recorder.stop().catch(report("recording-error", "recorder"));
});
on("record-cancel", () => {
  if (recorder.recording) recorder.recording.cancel();
  else recorder.stop();
});

on("player-pause", () => player.pause());
on("player-resume", () => {
  player.resume().catch(report("player-error", "player"));
});
on("player-stop", () => player.stop());
input("seek").addEventListener("input", () => player.seek(Number(input("seek").value)));

let wavUrl: string | null = null;

on("wav-convert", async () => {
  const entry = saved.get($<HTMLSelectElement>("wav-source").value);
  if (!entry) return;
  const { id } = entry.recording;
  $("wav-error").textContent = "";
  try {
    const wav = await toWav(entry.recording, { sampleRate: readNumber("wav-rate") });
    if (wavUrl) URL.revokeObjectURL(wavUrl);
    wavUrl = URL.createObjectURL(wav);
    const link = $<HTMLAnchorElement>("wav-download");
    link.href = wavUrl;
    link.download = `${id}.wav`;
    link.textContent = `${id}.wav (${wav.size} bytes)`;
    link.hidden = false;
    link.click();
    log("wav", `${id} → ${wav.type}, ${wav.size} bytes`);
  } catch (error) {
    report("wav-error", "wav")(error);
  }
});

on("theme-toggle", () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
});

player.subscribe(renderPlayer);
renderRecording();

log("playground", "ready — log is newest-first");
if (!isRecordingSupported()) log("playground", "recording is not supported in this browser");

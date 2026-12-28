const TIME_LIMIT_MS = 5000;
const PAST_ANY_END = Number.MAX_SAFE_INTEGER;

export const measureDuration = (
  src: string,
  onMeasured: (duration: number) => void,
): (() => void) => {
  const element = new Audio();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    element.removeEventListener("loadedmetadata", onMetadata);
    element.removeEventListener("durationchange", report);
    element.removeEventListener("error", stop);
    element.removeAttribute("src");
    element.load();
  };

  const report = (): void => {
    const { duration } = element;
    if (!Number.isFinite(duration) || duration <= 0) return;
    stop();
    onMeasured(duration);
  };

  const onMetadata = (): void => {
    if (element.duration === Number.POSITIVE_INFINITY) element.currentTime = PAST_ANY_END;
    else report();
  };

  element.addEventListener("loadedmetadata", onMetadata);
  element.addEventListener("durationchange", report);
  element.addEventListener("error", stop);
  element.muted = true;
  element.preload = "metadata";
  element.src = src;
  if (!src.startsWith("blob:")) timer = setTimeout(stop, TIME_LIMIT_MS);

  return stop;
};

const FFT_SIZE = 2048;
const FLOOR_DB = 60;
const RESUME_INTERVAL_MS = 1000;

export interface LevelMeter {
  read(): number;
  close(): void;
}

const ignore = (): void => {};

const toLevel = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const decibels = 20 * Math.log10(Math.sqrt(sum / samples.length));
  return Math.min(1, Math.max(0, (decibels + FLOOR_DB) / FLOOR_DB));
};

export const createLevelMeter = (stream: MediaStream): LevelMeter | null => {
  let context: AudioContext | undefined;
  try {
    const audio = new AudioContext();
    context = audio;
    const source = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    source.connect(analyser);
    const samples = new Float32Array(FFT_SIZE);
    let resumedAt = Number.NEGATIVE_INFINITY;

    const ensureRunning = (): void => {
      if (audio.state === "running" || performance.now() - resumedAt < RESUME_INTERVAL_MS) return;
      resumedAt = performance.now();
      audio.resume().catch(ignore);
    };

    ensureRunning();

    return {
      read: () => {
        try {
          ensureRunning();
          analyser.getFloatTimeDomainData(samples);
          return toLevel(samples);
        } catch {
          return 0;
        }
      },
      close: () => {
        try {
          source.disconnect();
          audio.close().catch(ignore);
        } catch {}
      },
    };
  } catch {
    context?.close().catch(ignore);
    return null;
  }
};

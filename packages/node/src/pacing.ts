export type Pacing = 'raf' | 'unpaced';

export function parseBrowserPacing(flags: readonly string[], env: string | undefined) {
  const parse = (value: string): Pacing => {
    if (value !== 'raf' && value !== 'unpaced') throw new Error(`Unknown browser pacing: ${JSON.stringify(value)}`);
    return value;
  };
  const fallback = env === undefined ? 'raf' : parse(env);
  let cli: Pacing | undefined;
  for (const flag of flags) {
    if (flag === '--pacing') throw new Error('Expected --pacing=raf or --pacing=unpaced');
    const mode = flag === '--unpaced' ? 'unpaced' : flag.startsWith('--pacing=') ? parse(flag.slice(9)) : undefined;
    if (mode === undefined) continue;
    if (cli !== undefined && cli !== mode) throw new Error('Conflicting browser pacing flags');
    cli = mode;
  }
  return { pacing: cli ?? fallback, explicit: cli !== undefined || env !== undefined };
}

// External fixtures intercept rAF to step a deterministic clock. Their runner
// passes the original browser rAF here for the actual pacing boundary.
export function createBrowserPacer(pacing: Pacing, raf = (callback: FrameRequestCallback) => requestAnimationFrame(callback)) {
  if (pacing === 'raf') return () => new Promise<number>(resolve => raf(resolve));
  const channel = new MessageChannel();
  return () => new Promise<void>(resolve => {
    channel.port1.onmessage = () => {
      channel.port1.onmessage = null;
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

export function frameTiming(pacing: Pacing, timedWallMs: number | null, completed: readonly number[]) {
  const measurable = timedWallMs !== null && timedWallMs > 0;
  return {
    pacing, timedWallMs,
    effectiveFps: measurable ? completed.length * 1000 / timedWallMs : null,
    dutyCycle: measurable ? completed.reduce((sum, ms) => sum + ms, 0) / timedWallMs : null,
  };
}

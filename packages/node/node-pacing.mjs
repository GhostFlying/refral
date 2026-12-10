import { setTimeout as delay } from 'node:timers/promises';

// A 60 Hz wall-clock control for Node, which has no compositor or real rAF.
// Missed ticks are skipped. Wait outside both frame latency clocks.
export function createNodeTimerPacer() {
  const interval = 1000 / 60;
  let next = performance.now();
  return async () => {
    const now = performance.now();
    if (next < now) next += Math.ceil((now - next) / interval) * interval;
    await delay(next - now);
    next += interval;
  };
}

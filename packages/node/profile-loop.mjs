import { writeFileSync } from 'node:fs';

// Off-clock only. The inspector profile is filtered by these named frames;
// the native sampler starts after the fixture has warmed.
export function profileNodeFrames(stem, render, finish) {
  const targetMs = Number(process.env.REFRAL_PROFILE_MS ?? '5000');
  if (!(targetMs >= 1000 && targetMs <= 60000)) throw new RangeError('Invalid profile duration.');
  writeFileSync(stem + '.ready', String(process.pid) + '\n');
  let frames = 0, renderMs = 0, finishMs = 0;
  const start = performance.now();
  let now = start;
  while (now - start < targetMs) {
    profileRenderFrame(render, frames++);
    const flushed = performance.now();
    profileFinishFrame(finish);
    const done = performance.now();
    renderMs += flushed - now;
    finishMs += done - flushed;
    now = done;
  }
  return { targetMs, frames, renderMs, finishMs };
}

function profileRenderFrame(render, index) {
  render(index);
}

function profileFinishFrame(finish) {
  finish();
}

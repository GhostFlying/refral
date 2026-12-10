import { expect, test } from '@playwright/test';

for (const backend of ['js', 'rust'] as const) {
  test(`renders, copies, reads and retires direct cube slices on ${backend}`, async ({ page }) => {
    await page.goto('/tests/fixtures/runner.html');
    const result = await page.evaluate(async backend => {
      const contextUrl = '/tests/fixtures/rtt-cases.ts';
      const caseUrl = '/tests/fixtures/direct-cubemap.ts';
      const { prepareRttContext } = await import(/* @vite-ignore */ contextUrl) as typeof import('../fixtures/rtt-cases');
      const { exerciseDirectCubemap } = await import(/* @vite-ignore */ caseUrl) as typeof import('../fixtures/direct-cubemap');
      const { gl, hooks, selectedCore, dispose } = await prepareRttContext(backend, 4, 4, true);
      try {
        const counts = exerciseDirectCubemap(gl, () => hooks!.stats.copies);
        await hooks!.device.queue.onSubmittedWorkDone();
        return { ...counts, selectedCore, errors: hooks!.errors };
      } finally {
        await dispose();
      }
    }, backend);
    expect(result).toEqual({ first: 6, warm: 0, selectedCore: backend, errors: [] });
  });
}

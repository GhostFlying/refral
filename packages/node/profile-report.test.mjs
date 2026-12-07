import { expect, it } from 'vitest';
import { mainThreadStacks, nativeProfile } from './profile-report.mjs';

const report = `Analysis of sampling node
Call graph:
    8 Thread_2: V8Worker
    + 8 semaphore_wait_trap  (in libsystem_kernel.dylib)
    10 Thread_1   DispatchQueue_1: com.apple.main-thread  (serial)
    + 10 start  (in dyld)
    +   7 Builtins_CallApiCallbackOptimizedNoProfiling  (in node)
    +   ! 6 refral::DrawArrays()  (in refral.node)
    +   ! : 5 rf_native_draw_arrays  (in refral.node)
    +   ! : | 4 refral::Host::State::Encode()  (in refral.node)
    +   ! : | + 3 refral::Host::State::Stage()  (in refral.node)
    +   2 InvokeNormalized<kOp_finish>()  (in refral.node)
    +   1 Builtins_ProxyGetProperty  (in node)

Binary Images:
`;

it('distributes inclusive counts once, using just the main thread', () => {
  expect(mainThreadStacks(report).map(({ count }) => count)).toEqual([1, 1, 1, 1, 3, 2, 1]);
  const attribution = nativeProfile(report, { route: 'rust-dawn', frames: 10, renderMs: 80, finishMs: 20 });
  expect(attribution.counts).toEqual({
    'fixture-js/v8': 1, 'v8-addon': 2, rust: 1, 'dawn-host': 4, finish: 2,
  });
  expect(attribution.detail).toMatchObject({
    'dawn-host/uniform/staging-copy': 3, 'dawn-host/draw-plan/encoding': 1, 'rust/draw-validation/planning': 1,
  });
  expect(attribution.estimatedRenderMs).toEqual({ 'fixture-js/v8': 1, 'v8-addon': 2, rust: 1, 'dawn-host': 4 });
});

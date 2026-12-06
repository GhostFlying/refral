type Phase = 'active' | 'dispatching' | 'restorable' | 'restoring' | 'permanent' | 'disposed';

export function createContextLoss(canvas: EventTarget, Events: typeof WebGLContextEvent,
  RealmTypeError: typeof TypeError, generation: {
  lose(): boolean; restore(): Promise<boolean>; invalidOperation(): void;
  recoverDevice?: boolean;
}) {
  let phase: Phase = 'active';
  let deviceLost = false;

  function lose(simulated: boolean, statusMessage: string) {
    if (!simulated) deviceLost = true;
    if (phase !== 'active' || !generation.lose()) {
      if (simulated && phase !== 'disposed') generation.invalidOperation();
      return;
    }
    phase = 'dispatching';
    setTimeout(() => {
      if (phase !== 'dispatching') return;
      const event = new Events('webglcontextlost', { cancelable: true, statusMessage });
      canvas.dispatchEvent(event);
      if (phase !== 'dispatching') return;
      phase = event.defaultPrevented && (!deviceLost || generation.recoverDevice) ? 'restorable' : 'permanent';
      if (phase === 'restorable' && deviceLost) restore(true);
    }, 0);
  }

  function restore(deviceRecovery: boolean) {
    phase = 'restoring';
    setTimeout(async () => {
      if (phase !== 'restoring' || (deviceLost && !deviceRecovery)) return;
      const restored = await generation.restore();
      if (phase !== 'restoring' || (deviceLost && !deviceRecovery)) return;
      if (!restored) { phase = deviceRecovery ? 'permanent' : 'restorable'; return; }
      deviceLost = false;
      phase = 'active';
      canvas.dispatchEvent(new Events('webglcontextrestored'));
    }, 0);
  }

  const extension: WEBGL_lose_context = {
    loseContext() {
      if (this !== extension) throw new RealmTypeError('Expected a WEBGL_lose_context receiver.');
      lose(true, '');
    },
    restoreContext() {
      if (this !== extension) throw new RealmTypeError('Expected a WEBGL_lose_context receiver.');
      if (phase === 'restoring' && !deviceLost) return;
      if (phase !== 'restorable' || deviceLost) { generation.invalidOperation(); return; }
      restore(false);
    },
  };

  return {
    extension,
    deviceLoss(message: string) { lose(false, message); },
    dispose() { phase = 'disposed'; },
    canRestore: () => phase === 'restoring' && (!deviceLost || generation.recoverDevice === true),
  };
}

import type { Layout } from './model';

// Protocol 9 reserves the upper half of safe integers for temporary snapshots.
export const isLive = (version: number) => version >= 2 ** 52;

function afterInputFrame(callback: () => void) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timeout = setTimeout(callback, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
  };
}

export function panelPublication(apply: (layout: Layout) => void, busy: () => boolean, defer = afterInputFrame) {
  let latestVersion = 0;
  let pending: Layout | undefined;
  let cancelDeferred: (() => void) | undefined;

  function flush() {
    if (!pending || cancelDeferred || busy()) return;
    const layout = pending;
    pending = undefined;
    apply(layout);
  }

  return {
    target(version: number) {
      // The newest snapshot may still be downloading when the gesture ends.
      if (isLive(latestVersion) !== isLive(version)) latestVersion = 0;
      latestVersion = Math.max(latestVersion, version - 1);
      if (pending && (pending.version < version || isLive(pending.version) !== isLive(version))) {
        const discarded = pending.version;
        pending = undefined;
        return discarded;
      }
    },
    receive(layout: Layout) {
      if (layout.version <= latestVersion) return;
      latestVersion = layout.version;
      pending = layout;
      flush();
    },
    settle() {
      if (cancelDeferred) return;
      // Release is observed during capture. Let the remaining input/click
      // handlers and any resulting React transition commit first.
      cancelDeferred = defer(() => {
        cancelDeferred = undefined;
        flush();
      });
    },
    disconnect() {
      pending = undefined;
      latestVersion = 0;
      cancelDeferred?.();
      cancelDeferred = undefined;
    },
  };
}

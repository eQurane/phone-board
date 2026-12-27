export function observePageInteraction(surface: Window | HTMLElement, onChange: (active: boolean) => void) {
  const window = 'ownerDocument' in surface ? surface.ownerDocument.defaultView ?? surface : surface;
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  const touches = new Map<number, AbortController>();
  const pointers = new Set<number>();
  let active = false;

  function notify() {
    const interacting = touches.size > 0 || pointers.size > 0;
    if (active === interacting) return;
    active = interacting;
    onChange(active);
  }

  function endTouches(event: Event) {
    for (const { identifier } of Array.from((event as TouchEvent).changedTouches)) {
      touches.get(identifier)?.abort();
      touches.delete(identifier);
    }
    notify();
  }

  function startTouches(event: Event) {
    for (const { identifier } of Array.from((event as TouchEvent).changedTouches)) {
      if (touches.has(identifier)) continue;
      const contact = new AbortController();
      touches.set(identifier, contact);
      // Touch events can keep their original target while the dashboard is replaced.
      const end = (release: Event) => endTouches(release);
      const releaseOptions = { ...options, signal: contact.signal };
      event.target?.addEventListener('touchend', end, releaseOptions);
      event.target?.addEventListener('touchcancel', end, releaseOptions);
    }
    notify();
  }

  function endPointer(event: Event) {
    const { pointerType, pointerId } = event as PointerEvent;
    if (pointerType === 'touch') return;
    pointers.delete(pointerId);
    notify();
  }

  function reset() {
    for (const contact of touches.values()) contact.abort();
    touches.clear();
    pointers.clear();
    notify();
  }

  // A touch pointer can be cancelled when native scrolling takes over.
  surface.addEventListener('touchstart', startTouches, options);
  window.addEventListener('touchend', endTouches, options);
  window.addEventListener('touchcancel', endTouches, options);
  surface.addEventListener('pointerdown', event => {
    const { pointerType, pointerId, button } = event as PointerEvent;
    if (pointerType === 'touch' || button !== 0) return;
    pointers.add(pointerId);
    notify();
  }, options);
  window.addEventListener('pointerup', endPointer, options);
  window.addEventListener('pointercancel', endPointer, options);
  window.addEventListener('blur', event => {
    if (event.target === window) reset();
  }, options);

  return {
    reset,
    dispose() {
      listeners.abort();
      reset();
    },
  };
}

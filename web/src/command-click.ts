import { useRef, type MouseEvent, type PointerEvent } from 'react';

// Telemetry can replace a toggle's action or target during a press, even
// when the panel is still showing the same layout version.
export function useCommandClick(command: unknown, run?: () => void) {
  const pressed = useRef<string>(undefined);
  return {
    onPointerDown(event: PointerEvent) {
      if (event.isPrimary && event.button === 0) pressed.current = run && JSON.stringify(command);
    },
    onPointerCancel() { pressed.current = undefined; },
    onClick(event: MouseEvent) {
      const original = pressed.current;
      pressed.current = undefined;
      // Keyboard and accessibility activation have no preceding pointer event.
      if (event.detail === 0 || (original !== undefined && original === JSON.stringify(command))) run?.();
    },
  };
}

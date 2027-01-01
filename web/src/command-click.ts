import { useRef, type MouseEvent, type PointerEvent } from 'react';

type Command = Readonly<Record<string, string | number | boolean | undefined>>;

function sameCommand(original?: Command, current?: Command) {
  if (!original || !current || Object.keys(original).length !== Object.keys(current).length) return false;
  return Object.entries(original).every(([key, value]) => Object.hasOwn(current, key) && current[key] === value);
}

// Telemetry can replace a toggle's action or target during a press, even
// when the panel is still showing the same layout version.
export function useCommandClick(command?: Command, run?: () => void) {
  const pressed = useRef<Command>(undefined);
  return {
    onPointerDown(event: PointerEvent) {
      if (event.isPrimary && event.button === 0) pressed.current = run && command;
    },
    onPointerCancel() { pressed.current = undefined; },
    onClick(event: MouseEvent) {
      const original = pressed.current;
      pressed.current = undefined;
      // Keyboard and accessibility activation have no preceding pointer event.
      if (event.detail === 0 || sameCommand(original, command)) run?.();
    },
  };
}

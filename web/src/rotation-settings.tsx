import { useState } from 'react';
import {
  defaultPageRotation, isPageDuration, pageDurationLimits,
  type DashboardRotation, type Page, type PageRotation,
} from './model';
import './rotation-settings.css';

export function RotationSettings({ enabled, page, onDashboardChange, onPageChange }: {
  enabled: boolean;
  page: Page;
  onDashboardChange: (rotation: DashboardRotation) => void;
  onPageChange: (id: string, changes: Partial<PageRotation>) => void;
}) {
  const settings = page.rotation ?? defaultPageRotation;
  return <details className="rotation-settings">
    <summary>Ротация страниц</summary>
    <label>
      <input type="checkbox" checked={enabled}
        onChange={event => onDashboardChange({ enabled: event.currentTarget.checked })} />
      Включить ротацию
    </label>
    <fieldset>
      <legend>{page.name}</legend>
      <label>
        <input type="checkbox" checked={settings.included}
          onChange={event => onPageChange(page.id, { included: event.currentTarget.checked })} />
        Включить в цикл
      </label>
      <DurationInput key={page.id} value={settings.durationSeconds}
        onCommit={durationSeconds => onPageChange(page.id, { durationSeconds })} />
    </fieldset>
  </details>;
}

function DurationInput({ value, onCommit }: { value: number; onCommit: (value: number) => void }) {
  const [input, setInput] = useState<string>();
  const invalid = input !== undefined && !isPageDuration(Number(input));
  return <label className="rotation-duration">
    <span>Время показа, с</span>
    <input type="number" min={pageDurationLimits.min} max={pageDurationLimits.max}
      step={1} inputMode="numeric" value={input ?? value} aria-invalid={invalid}
      onChange={event => setInput(event.currentTarget.value)}
      onBlur={() => {
        if (input !== undefined && !invalid) onCommit(Number(input));
        setInput(undefined);
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setInput(undefined);
      }} />
  </label>;
}

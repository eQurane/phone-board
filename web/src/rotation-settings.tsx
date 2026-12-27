import { useState } from 'react';
import {
  defaultDashboardRotation, defaultPageRotation, interactionPauseLimits, isInteractionPause, isPageDuration, pageDurationLimits,
  type DashboardRotation, type Page, type PageRotation,
} from './model';
import './rotation-settings.css';

export function RotationSettings({ rotation, page, onDashboardChange, onPageChange }: {
  rotation?: DashboardRotation;
  page: Page;
  onDashboardChange: (changes: Partial<DashboardRotation>) => void;
  onPageChange: (id: string, changes: Partial<PageRotation>) => void;
}) {
  const settings = page.rotation ?? defaultPageRotation;
  return <details className="rotation-settings">
    <summary>Ротация страниц</summary>
    <label>
      <input type="checkbox" checked={rotation?.enabled ?? defaultDashboardRotation.enabled}
        onChange={event => onDashboardChange({ enabled: event.currentTarget.checked })} />
      Включить ротацию
    </label>
    <DurationInput label="Пауза после взаимодействия, с"
      value={rotation?.interactionPauseSeconds ?? defaultDashboardRotation.interactionPauseSeconds}
      limits={interactionPauseLimits} isValid={isInteractionPause}
      onCommit={interactionPauseSeconds => onDashboardChange({ interactionPauseSeconds })} />
    <fieldset>
      <legend>{page.name}</legend>
      <label>
        <input type="checkbox" checked={settings.included}
          onChange={event => onPageChange(page.id, { included: event.currentTarget.checked })} />
        Включить в цикл
      </label>
      <DurationInput key={page.id} label="Время показа, с" value={settings.durationSeconds}
        limits={pageDurationLimits} isValid={isPageDuration}
        onCommit={durationSeconds => onPageChange(page.id, { durationSeconds })} />
    </fieldset>
  </details>;
}

function DurationInput({ label, value, limits, isValid, onCommit }: {
  label: string; value: number; limits: { min: number; max: number };
  isValid: (value: number) => boolean; onCommit: (value: number) => void;
}) {
  const [input, setInput] = useState<string>();
  const invalid = input !== undefined && (input === '' || !isValid(Number(input)));
  return <label className="rotation-duration">
    <span>{label}</span>
    <input type="number" min={limits.min} max={limits.max}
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

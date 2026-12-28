import { useState } from 'react';
import {
  defaultDashboardRotation, defaultPageRotation, interactionPauseLimits, isInteractionPause, isPageDuration, pageDurationLimits,
  type DashboardRotation, type Page, type PageRotation,
} from './model';
import {
  defaultDashboardTransition, isTransitionDuration, transitionDurationLimits, transitionEffects,
  type DashboardTransition, type TransitionEffect,
} from './transition-settings';
import './rotation-settings.css';

const effectLabels: Record<TransitionEffect, string> = { fade: 'Fade', slide: 'Slide', none: 'Без анимации' };

export function RotationSettings({ rotation, transition = defaultDashboardTransition, page, onDashboardChange, onTransitionChange, onPageChange }: {
  rotation?: DashboardRotation;
  transition?: DashboardTransition;
  page: Page;
  onDashboardChange: (changes: Partial<DashboardRotation>) => void;
  onTransitionChange: (changes: Partial<DashboardTransition>) => void;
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
    <label className="rotation-duration">Эффект перехода
      <select value={transition.effect}
        onChange={event => onTransitionChange({ effect: event.currentTarget.value as TransitionEffect })}>
        {transitionEffects.map(effect => <option key={effect} value={effect}>{effectLabels[effect]}</option>)}
      </select>
    </label>
    <DurationInput label="Длительность перехода, мс" value={transition.durationMs}
      limits={transitionDurationLimits} isValid={isTransitionDuration}
      onCommit={durationMs => onTransitionChange({ durationMs })} />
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

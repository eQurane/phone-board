import { useId } from 'react';
import {
  defaultDashboardNavigation, navigationIndicators, navigationPlacements, navigationPositions, navigationVisibilityModes,
  type DashboardNavigation,
} from './navigation-settings';
import './editor-navigation-settings.css';

export function NavigationSettings({ settings = defaultDashboardNavigation, onChange }: {
  settings?: DashboardNavigation;
  onChange: (changes: Partial<DashboardNavigation>) => void;
}) {
  const autoHide = settings.visibility === 'autoHide';
  return <details className="navigation-settings">
    <summary>Панель навигации</summary>
    <Options label="Видимость" options={navigationVisibilityModes} value={settings.visibility}
      onChange={visibility => onChange({ visibility })} />
    <Options label="Индикаторы" options={navigationIndicators} value={settings.indicator}
      onChange={indicator => onChange({ indicator })} />
    <Options label="Положение" options={navigationPositions} value={settings.position}
      onChange={position => onChange({ position })} />
    <Options label="Размещение" options={navigationPlacements} value={autoHide ? 'overlay' : settings.placement}
      disabled={autoHide} onChange={placement => onChange({ placement })} />
    <label>
      <input type="checkbox" checked={settings.showArrows}
        onChange={event => onChange({ showArrows: event.currentTarget.checked })} />
      Стрелки
    </label>
    <label>
      <input type="checkbox" checked={settings.showCountdown}
        onChange={event => onChange({ showCountdown: event.currentTarget.checked })} />
      Время до перехода
    </label>
  </details>;
}

function Options<Option extends string>({ label, options, value, disabled, onChange }: {
  label: string;
  options: Record<Option, string>;
  value: Option;
  disabled?: boolean;
  onChange: (value: Option) => void;
}) {
  const id = useId();
  return <div className="navigation-option">
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value as Option)}>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{String(text)}</option>)}
    </select>
  </div>;
}

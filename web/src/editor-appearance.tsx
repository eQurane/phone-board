import {
  defaultPageAppearance, defaultWorkspace, maxCardRadius, maxGridGap, maxWorkspacePadding,
  type DashboardWorkspace, type PageAppearance, type PageBackground,
} from './page-appearance';
import './editor-appearance.css';

const workspaceToggles = {
  showBrand: 'Логотип и название Phone Board',
  showStatus: 'Статус подключения',
  showPageName: 'Название страницы',
  avoidCutout: 'Учитывать вырез камеры',
} as const;

export function WorkspaceSettings({ settings = defaultWorkspace, onChange }: {
  settings?: DashboardWorkspace;
  onChange: (changes: Partial<DashboardWorkspace>) => void;
}) {
  return <details className="appearance-settings">
    <summary>Рабочая область ориентации</summary>
    <div className="appearance-settings-toggles">
      {Object.entries(workspaceToggles).map(([key, label]) => {
        const setting = key as keyof typeof workspaceToggles;
        return <label key={key}>
          <input type="checkbox" checked={settings[setting]}
            onChange={event => onChange({ [setting]: event.currentTarget.checked })} />
          {label}
        </label>;
      })}
    </div>
    <div className="appearance-settings-fields">
      <NumberSetting label="Внешний отступ, px" value={settings.padding} max={maxWorkspacePadding}
        onChange={padding => onChange({ padding })} />
      <NumberSetting label="Промежуток автосетки, px" value={settings.gap} max={maxGridGap}
        onChange={gap => onChange({ gap })} />
      <NumberSetting label="Скругление карточек, px" value={settings.cardRadius} max={maxCardRadius}
        onChange={cardRadius => onChange({ cardRadius })} />
    </div>
  </details>;
}

export function PageAppearanceSettings({ settings = defaultPageAppearance, onChange, onColorEditStart, onColorEditEnd }: {
  settings?: PageAppearance;
  onChange: (changes: Partial<PageAppearance>, grouped?: boolean) => void;
  onColorEditStart: () => void;
  onColorEditEnd: () => void;
}) {
  const { background, cardOpacity } = settings;
  const colorHandlers = { onFocus: onColorEditStart, onBlur: onColorEditEnd };

  function changeBackground(kind: PageBackground['kind']) {
    const { color } = background;
    const endColor = background.kind === 'solid' ? '#222b32' : background.endColor;
    if (kind === 'solid') onChange({ background: { kind, color } });
    else if (kind === 'radial') onChange({ background: { kind, color, endColor } });
    else onChange({ background: { kind, color, endColor, angle: 135 } });
  }

  return <details className="appearance-settings">
    <summary>Оформление страницы</summary>
    <div className="appearance-settings-fields">
      <label>Фон страницы
        <select value={background.kind} onChange={event => changeBackground(event.currentTarget.value as PageBackground['kind'])}>
          <option value="solid">Сплошной</option>
          <option value="linear">Линейный градиент</option>
          <option value="radial">Радиальный градиент</option>
        </select>
      </label>
      <label>{background.kind === 'solid' ? 'Цвет фона' : 'Начальный цвет'}
        <input type="color" value={background.color} {...colorHandlers}
          onChange={event => onChange({ background: { ...background, color: event.currentTarget.value } }, true)} />
      </label>
      {background.kind !== 'solid' && <label>Конечный цвет
        <input type="color" value={background.endColor} {...colorHandlers}
          onChange={event => onChange({ background: { ...background, endColor: event.currentTarget.value } }, true)} />
      </label>}
      {background.kind === 'linear' && <NumberSetting label="Направление, °" value={background.angle} max={360}
        onChange={angle => onChange({ background: { ...background, angle } })} />}
      <NumberSetting label="Непрозрачность фона карточек, %" value={cardOpacity} max={100}
        onChange={cardOpacity => onChange({ cardOpacity })} />
    </div>
  </details>;
}

function NumberSetting({ label, value, max, onChange }: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return <label>
    {label}
    <input key={value} type="number" min={0} max={max} step={1} required defaultValue={value}
      onKeyDown={event => {
        if (event.key === 'Escape') event.currentTarget.value = String(value);
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
      }}
      onBlur={event => {
        const field = event.currentTarget;
        if (field.validity.valid) onChange(field.valueAsNumber);
        else field.value = String(value);
      }} />
  </label>;
}

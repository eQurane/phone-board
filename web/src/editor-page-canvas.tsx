import { canvasAlignments, isCanvasDimension, maxCanvasDimension, type CanvasAlignment, type PageCanvas } from './page-canvas';
import type { CanvasWarnings } from './page-canvas-view';
import type { ScreenSize } from './preview-screen';
import './editor-page-canvas.css';

export function PageCanvasSettings({ canvas, phoneSize, warnings, onChange, onColorEditStart, onColorEditEnd }: {
  canvas: PageCanvas;
  phoneSize?: ScreenSize;
  warnings?: CanvasWarnings;
  onChange: (changes: Partial<PageCanvas>, grouped?: boolean) => void;
  onColorEditStart: () => void;
  onColorEditEnd: () => void;
}) {
  return <section className="canvas-settings" aria-label="Холст страницы">
    <div className="canvas-settings-row">
      <Dimension label="Ширина холста" value={canvas.width} onChange={width => onChange({ width })} />
      <Dimension label="Высота холста" value={canvas.height} onChange={height => onChange({ height })} />
      <button type="button" disabled={!phoneSize} title={phoneSize
        ? `${phoneSize.width} × ${phoneSize.height} CSS px`
        : 'Подключите телефон и поверните его в ориентацию этой страницы'}
        onClick={() => phoneSize && onChange(phoneSize)}>Размеры с телефона</button>
    </div>
    <div className="canvas-settings-row">
      <label>Масштабирование
        <select value={canvas.mode} onChange={event => onChange({ mode: event.currentTarget.value as PageCanvas['mode'] })}>
          <option value="fit">Fit — вписать</option>
          <option value="stretch">Stretch — растянуть</option>
          <option value="responsive">Responsive — адаптивная сетка</option>
        </select>
      </label>
      {canvas.mode === 'fit' && <>
        <Alignment label="По горизонтали" value={canvas.alignX} names={['Слева', 'По центру', 'Справа']}
          onChange={alignX => onChange({ alignX })} />
        <Alignment label="По вертикали" value={canvas.alignY} names={['Сверху', 'По центру', 'Снизу']}
          onChange={alignY => onChange({ alignY })} />
        <label>Цвет полей<input type="color" value={canvas.letterboxColor}
          onFocus={onColorEditStart} onBlur={onColorEditEnd}
          onChange={event => onChange({ letterboxColor: event.currentTarget.value }, true)} /></label>
      </>}
    </div>
    {warnings && (warnings.text || warnings.controls) && <p className="canvas-warning" role="status">
      {warnings.text && 'На выбранном экране текст может быть слишком мелким.'}
      {warnings.text && warnings.controls && ' '}
      {warnings.controls && 'Некоторые элементы управления могут быть слишком мелкими.'}
    </p>}
  </section>;
}

function Dimension({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label>
    {label}
    <input key={value} type="number" min={1} max={maxCanvasDimension} step={1} defaultValue={value}
      onKeyDown={event => {
        if (event.key === 'Escape') event.currentTarget.value = String(value);
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
      }}
      onBlur={event => {
        const field = event.currentTarget;
        if (isCanvasDimension(field.valueAsNumber)) onChange(field.valueAsNumber);
        else field.value = String(value);
      }} />
  </label>;
}

function Alignment({ label, value, names, onChange }: {
  label: string; value: CanvasAlignment; names: readonly string[]; onChange: (value: CanvasAlignment) => void;
}) {
  return <label>
    {label}
    <select value={value} onChange={event => onChange(event.currentTarget.value as CanvasAlignment)}>
      {canvasAlignments.map((option, index) => <option key={option} value={option}>{names[index]}</option>)}
    </select>
  </label>;
}

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ViewOrientation } from './model';
import type { PanelScreen } from './panel-screen';
import {
  defaultPreviewScreen, fitPreviewScale, previewScreenPresets, previewSize, stepPreviewScale,
  type PreviewScreen, type ScreenSize,
} from './preview-screen';
import { noCutoutInsets, PreviewSafeInsets } from './workspace-insets';
import './editor-preview-screen.css';

const densityFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export function EditorPreviewScreen({ view, phone, children }: {
  view: ViewOrientation;
  phone?: PanelScreen | null;
  children: ReactNode;
}) {
  const [source, setSource] = useState<PreviewScreen>(defaultPreviewScreen);
  const [custom, setCustom] = useState<ScreenSize>();
  const [manualScale, setManualScale] = useState<number>();
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<ScreenSize>({ width: 300, height: 500 });
  const size = previewSize(source, view, phone, custom);
  const safeInsets = source === 'connected' && phone?.orientation === view ? phone.safeInsets : noCutoutInsets;
  const scale = manualScale ?? fitPreviewScale(size, available);

  useLayoutEffect(() => {
    const stageElement = stage.current!;
    const frameElement = frame.current!;
    const measure = () => {
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(frameElement);
      const width = Math.max(1, stageElement.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
      const height = Math.max(1, stageElement.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom));
      setAvailable(previous => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stageElement);
    return () => observer.disconnect();
  }, []);

  return <>
    <div className="preview-device-controls">
      <label className="preview-setting">Экран предпросмотра
        <select value={source} onChange={event => {
          const next = event.currentTarget.value as PreviewScreen;
          if (next === 'custom' && !custom) setCustom(size);
          setSource(next);
        }}>
          {Object.entries(previewScreenPresets).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
          <option value="custom">Свой размер</option>
          <option value="connected" disabled={!phone}>
            {phone ? 'Подключённый телефон' : 'Подключённый телефон недоступен'}
          </option>
        </select>
      </label>
      {source === 'custom' && <div className="preview-custom-size">
        <ScreenDimension label="Ширина экрана" value={size.width}
          onChange={width => setCustom(previous => ({ ...(previous ?? size), width }))} />
        <ScreenDimension label="Высота экрана" value={size.height}
          onChange={height => setCustom(previous => ({ ...(previous ?? size), height }))} />
      </div>}
      <div className="preview-setting">
        <span className="preview-screen-dimensions">
          {source === 'connected' && !phone && <span>{previewScreenPresets[defaultPreviewScreen].label} · </span>}
          {size.width} × {size.height} CSS px
        </span>
        <div className="preview-zoom-controls" role="group" aria-label="Масштаб предпросмотра">
          <button type="button" aria-label="Уменьшить" onClick={() => setManualScale(stepPreviewScale(scale, 'out'))}>−</button>
          <output aria-label="Масштаб">{Math.round(scale * 100)} %</output>
          <button type="button" aria-label="Увеличить" onClick={() => setManualScale(stepPreviewScale(scale, 'in'))}>+</button>
          <button type="button" aria-pressed={manualScale === undefined} onClick={() => setManualScale(undefined)}>Вписать</button>
        </div>
      </div>
      {source === 'connected' && phone && <div className="preview-device-details">
        {phone.orientation !== view && <span>На телефоне {phone.width} × {phone.height} CSS px</span>}
        {phone.workArea && <span>Рабочая область телефона {phone.workArea.width} × {phone.workArea.height} CSS px</span>}
        <span>Плотность {densityFormat.format(phone.density)}×</span>
        <SafeInsets insets={phone.safeInsets} />
      </div>}
    </div>
    <div ref={stage} className={`preview-stage ${view}`}>
      <div ref={frame} className="preview-device-frame">
        <div className="device-shell">
          <div className="preview-device-clip" style={{ width: size.width * scale, height: size.height * scale }}>
            <div className="device-screen" style={{ ...size, transform: `scale(${scale})` }}>
              <PreviewSafeInsets.Provider value={safeInsets}>{children}</PreviewSafeInsets.Provider>
            </div>
          </div>
        </div>
      </div>
    </div>
  </>;
}

function SafeInsets({ insets }: { insets: PanelScreen['safeInsets'] }) {
  const sides = [
    [insets.top, 'сверху'], [insets.right, 'справа'], [insets.bottom, 'снизу'], [insets.left, 'слева'],
  ] as const;
  const active = sides.filter(([size]) => size > 0).map(([size, side]) => `${size} px ${side}`);
  return active.length > 0 && <span>Безопасные отступы · {active.join(', ')}</span>;
}

function ScreenDimension({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label>
    {label}
    <input type="number" min={1} max={16384} step={1} defaultValue={value}
      onChange={event => {
        const input = event.currentTarget;
        if (input.validity.valid && input.value) onChange(input.valueAsNumber);
      }}
      onBlur={event => { event.currentTarget.value = String(value); }} />
  </label>;
}

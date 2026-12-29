import { useEffect, useRef, useState } from 'react';
import type { Metrics, MetricDescriptor, Monitoring } from './model';
import type { Widget } from './widgets';
import { WidgetView } from './widget-view';
import { testMetrics } from './widget-preview-data';

export function WidgetPreview({ widget, metrics, catalog, monitoring, close }: {
  widget: Widget; metrics: Metrics | null; catalog: MetricDescriptor[]; monitoring?: Monitoring; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState('live');
  const sources = [...new Set(widget.layers.flatMap(layer => layer.source ? [layer.source] : []))];
  const [fields, setFields] = useState<Record<string,string>>(() => Object.fromEntries(sources.map(source => [
    source, source === 'gpu' ? '95' : source === 'gpu.temp' ? '85' : String(metrics?.values?.[source]?.value ?? ''),
  ])));
  useEffect(() => { dialog.current?.showModal(); }, []);
  const sample = mode === 'manual' ? testMetrics(fields,metrics) : mode === 'live' ? metrics : null;
  return <dialog className="widget-dialog widget-compare" ref={dialog} onCancel={close} aria-label="Предпросмотр виджета">
    <header className="widget-toolbar">
      <h2>Предпросмотр · {widget.name}</h2>
      <select aria-label="Данные предпросмотра" value={mode} onChange={e => setMode(e.target.value)}>
        <option value="live">Данные ПК</option><option value="manual">Тестовые значения</option>
        <option value="none">Нет данных</option>
      </select>
      <button className="icon-button" aria-label="Закрыть предпросмотр" onClick={close}>×</button>
    </header>
    {mode === 'manual' && <div className="widget-samples widget-fields">
      {sources.map(source => {
        const [id, process] = source.split(':');
        return <label key={source}>{catalog.find(item => item.id === id)?.label ?? id}{process && ' · ' + process}
          <input value={fields[source]} placeholder="Нет данных"
            onChange={e => setFields({ ...fields, [source]:e.target.value })} /></label>;
      })}
      {!sources.length && <small>В виджете нет источников данных.</small>}
    </div>}
    <div className="widget-sizes">
      {[[240,240],[480,160]].map(([width,height]) => <figure key={width}>
        <div style={{ width,height }}>
          <WidgetView widget={widget} metrics={sample}
            monitoring={mode === 'manual' && monitoring ? {...monitoring,rules:{}} : monitoring} />
        </div>
        <figcaption>{width} × {height} · {widget.mode ?? 'fit'}</figcaption>
      </figure>)}
    </div>
    <p>Проверка использует только доступные показания или введённые здесь значения. Панель и настройки сбора не меняются.</p>
  </dialog>;
}

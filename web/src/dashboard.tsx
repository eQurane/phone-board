import type { CSSProperties } from 'react';
import { Icon, metricIcon } from './icons';
import { formatMetricNumber, legacyCatalog, metricKey, readingFor, type Card, type MetricDescriptor, type Metrics } from './model';
import './dashboard.css';

export function Dashboard({ cards, metrics, selected, onSelect, catalog = legacyCatalog, published }: {
  cards: Card[]; metrics: Metrics | null; selected?: string; onSelect?: (id: string) => void; catalog?: MetricDescriptor[]; published?: Card[];
}) {
  const publishedKeys = published && new Set(published.map(metricKey));
  return <section className="dashboard" aria-label="Панель мониторинга">
    <header className="dashboard-header">
      <div className="dashboard-title"><Icon name="logo" size={23} />Phone Box</div>
      <span className={`dashboard-status${metrics ? ' is-live' : ''}`}>
        <span aria-hidden="true" />{metrics ? 'Данные с ПК' : 'Ожидание данных'}
      </span>
    </header>
    <div className={cards.length >= 4 ? 'dashboard-grid dense' : 'dashboard-grid'} data-count={cards.length}>
      {cards.map(card => {
        const descriptor = catalog.find(item => item.id === card.metric);
        const waiting = metrics && descriptor && publishedKeys && !publishedKeys.has(metricKey(card));
        const reading = readingFor(card, metrics) ?? (waiting ? { value: null, unit: '', detail: 'Данные после применения' } : undefined);
        return <MetricCard key={card.id} card={card} reading={reading} descriptor={descriptor}
          selected={selected === card.id} onClick={onSelect ? () => onSelect(card.id) : undefined} />;
      })}
    </div>
  </section>;
}

function MetricCard({ card, reading, descriptor, selected, onClick }: {
  card: Card; reading: ReturnType<typeof readingFor>; descriptor?: MetricDescriptor; selected: boolean; onClick?: () => void;
}) {
  const value = reading?.value;
  const display = typeof value === 'number' ? formatMetricNumber(value) : value ?? '—';
  const unit = value != null && reading?.unit;
  const percent = reading?.percent;
  const showBar = card.bar && percent !== undefined;
  const perCore = card.metric === 'cpu.cores' || card.metric === 'cpu.logical';
  const style = { '--accent': card.color, '--value': `${Math.min(100, Math.max(0, percent ?? 0))}%` } as CSSProperties;
  const contents = <>
    <span className="metric-header">
      <span className="metric-icon"><Icon name={metricIcon(card.metric, descriptor?.group)} size={18} /></span>
      <span className="metric-label">{card.label || descriptor?.label || card.metric}
        {card.process && <span className="metric-process">{card.process}</span>}
      </span>
    </span>
    <span className={`metric-value${typeof value === 'string' || display.length > 6 ? ' is-compact' : ''}`}>
      {display}{unit && <span className="metric-unit"> {unit}</span>}
      {perCore && value != null && <span className="metric-unit"> макс.</span>}
    </span>
    {showBar && <span className="metric-bar" aria-hidden="true"><span /></span>}
    {reading?.detail && <span className="metric-detail">{reading.detail}</span>}
    {!!reading?.rows?.length && <span className={perCore ? 'metric-rows cores' : 'metric-rows'}>
      {reading.rows.map((row, index) => <span className="metric-row" key={index}>
        <span>{row.label}</span><span>{row.value}</span>
      </span>)}
    </span>}
  </>;
  if (onClick) return <button type="button" className={`metric-card${selected ? ' is-selected' : ''}`}
    aria-pressed={selected} style={style} onClick={onClick}>{contents}</button>;
  return <article className="metric-card" style={style}>{contents}</article>;
}

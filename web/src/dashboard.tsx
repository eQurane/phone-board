import type { CSSProperties } from 'react';
import { Icon } from './icons';
import { metricOptions, type Card, type Metrics } from './model';
import './dashboard.css';

const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

export function Dashboard({ cards, metrics, selected, onSelect }: {
  cards: Card[]; metrics: Metrics | null; selected?: string; onSelect?: (id: string) => void;
}) {
  return <section className="dashboard" aria-label="Панель мониторинга">
    <header className="dashboard-header">
      <div className="dashboard-title"><Icon name="logo" size={23} />Phone Box</div>
      <span className={`dashboard-status${metrics ? ' is-live' : ''}`}>
        <span aria-hidden="true" />{metrics ? 'Данные с ПК' : 'Ожидание данных'}
      </span>
    </header>
    <div className="dashboard-grid">
      {cards.map(card => <MetricCard key={card.id} card={card} metrics={metrics}
        selected={selected === card.id} onClick={onSelect ? () => onSelect(card.id) : undefined} />)}
    </div>
  </section>;
}

function MetricCard({ card, metrics, selected, onClick }: {
  card: Card; metrics: Metrics | null; selected: boolean; onClick?: () => void;
}) {
  const value = metrics?.[card.metric];
  const style = { '--accent': card.color, '--value': `${value ?? 0}%` } as CSSProperties;
  const contents = <>
    <div className="metric-header">
      <span className="metric-icon"><Icon name={card.metric} size={18} /></span>
      <span className="metric-label">{card.label || metricOptions[card.metric].label}</span>
    </div>
    <div className="metric-value">{value === undefined ? '—' : Math.round(value)}<span>%</span></div>
    {card.bar && <div className="metric-bar" aria-hidden="true"><span /></div>}
    {card.metric === 'ram' && metrics && <div className="metric-detail">
      {numberFormat.format(metrics.usedMiB / 1024)} из {numberFormat.format(metrics.totalMiB / 1024)} ГиБ
    </div>}
  </>;
  if (onClick) return <button type="button" className={`metric-card${selected ? ' is-selected' : ''}`}
    aria-pressed={selected} style={style} onClick={onClick}>{contents}</button>;
  return <article className="metric-card" style={style}>{contents}</article>;
}

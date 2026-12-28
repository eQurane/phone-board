import type { CSSProperties } from 'react';
import { Icon } from './icons';
import type { Card } from './model';
import type { NavigationButton } from './navigation-cards';
import './navigation-card.css';

export function NavigationCard({ card, button, selected, onClick, pinned }: {
  card: Card; button: NavigationButton; selected: boolean; onClick?: () => void; pinned?: boolean;
}) {
  return <div className="navigation-card-slot">
    <button type="button" className={`navigation-card${selected ? ' is-selected' : ''}`}
      data-size={button.size} style={{ '--navigation-color': card.color } as CSSProperties}
      disabled={!onClick} onClick={onClick} title={card.label}
      aria-pressed={button.action === 'togglePin' ? pinned : undefined}>
      {button.icon !== 'none' && <Icon name={button.icon} />}
      <span className="metric-label">{card.label}</span>
    </button>
  </div>;
}

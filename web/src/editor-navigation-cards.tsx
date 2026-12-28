import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import type { MetricDescriptor, Page } from './model';
import {
  navigationActions, navigationIcons, navigationMetric, navigationSizes,
  type NavigationAction, type NavigationButton, type NavigationIcon, type NavigationSize,
} from './navigation-cards';
import type { PageLinkResolution } from './page-operations';

export const navigationOption: MetricDescriptor = {
  id: navigationMetric, label: 'Кнопка перехода', group: 'Навигация', color: '#78cffe', bar: false,
};

const actionLabels: Record<NavigationAction, string> = {
  page: 'Открыть страницу', next: 'Следующая страница', previous: 'Предыдущая страница', togglePin: 'Переключить закрепление',
};
const iconLabels: Record<NavigationIcon, string> = {
  none: 'Без иконки', arrowRight: 'Стрелка вправо', arrowLeft: 'Стрелка влево', pin: 'Закрепление',
};
const sizeLabels: Record<NavigationSize, string> = { small: 'Малый', medium: 'Средний', large: 'Большой' };

export function NavigationCardFields({ button, pages, pageId, onChange }: {
  button: NavigationButton; pages: readonly Page[]; pageId?: string; onChange: (button: NavigationButton) => void;
}) {
  return <>
    <label className="field">Действие
      <select value={button.action} onChange={event => {
        const action = event.currentTarget.value as NavigationAction;
        const { icon, size } = button;
        const target = pages.find(page => page.id !== pageId) ?? pages[0];
        if (action !== 'page') onChange({ action, icon, size });
        else if (target) onChange({ action, icon, size, targetPageId: target.id });
      }}>
        {navigationActions.map(action => <option key={action} value={action}>{actionLabels[action]}</option>)}
      </select>
    </label>
    {button.action === 'page' && <label className="field">Целевая страница
      <select value={button.targetPageId ?? ''} onChange={event => onChange({ ...button, targetPageId: event.currentTarget.value })}>
        {!pages.some(page => page.id === button.targetPageId) && <option value="" disabled>Выберите страницу</option>}
        {pages.map(page => <option key={page.id} value={page.id}>{page.name}</option>)}
      </select>
    </label>}
    <label className="field">Иконка
      <select value={button.icon} onChange={event => onChange({ ...button, icon: event.currentTarget.value as NavigationIcon })}>
        {navigationIcons.map(icon => <option key={icon} value={icon}>{iconLabels[icon]}</option>)}
      </select>
    </label>
    <label className="field">Размер кнопки
      <select value={button.size} onChange={event => onChange({ ...button, size: event.currentTarget.value as NavigationSize })}>
        {navigationSizes.map(size => <option key={size} value={size}>{sizeLabels[size]}</option>)}
      </select>
    </label>
  </>;
}

export function RemoveLinkedPageDialog({ page, destinations, links, onRemove, onClose }: {
  page: Page; destinations: readonly Page[]; links: number;
  onRemove: (resolution: PageLinkResolution) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState(destinations[0]?.id ?? '');
  useEffect(() => { dialog.current?.showModal(); }, []);
  const validTarget = destinations.some(destination => destination.id === target);

  return <dialog ref={dialog} className="pair-dialog" onClose={onClose} aria-labelledby="remove-linked-page-title">
    <div className="dialog-header">
      <div className="dialog-icon"><Icon name="trash" size={20} /></div>
      <button type="button" className="icon-button" aria-label="Закрыть" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </div>
    <h2 id="remove-linked-page-title">Удалить страницу «{page.name}»</h2>
    <p>На эту страницу ведут кнопки перехода. Связанных кнопок: {links}.</p>
    <label className="field">Новая целевая страница
      <select value={validTarget ? target : ''} onChange={event => setTarget(event.currentTarget.value)}>
        {!validTarget && <option value="" disabled>Выберите страницу</option>}
        {destinations.map(destination => <option key={destination.id} value={destination.id}>{destination.name}</option>)}
      </select>
    </label>
    <button type="button" className="button primary-button dialog-action" disabled={!validTarget}
      onClick={() => onRemove({ type: 'redirect', targetPageId: target })}>Удалить страницу и перенаправить кнопки</button>
    <button type="button" className="button dialog-action delete-button"
      onClick={() => onRemove({ type: 'delete' })}>Удалить страницу и связанные кнопки</button>
    <button type="button" className="button dialog-action" autoFocus onClick={() => dialog.current?.close()}>Отмена</button>
  </dialog>;
}

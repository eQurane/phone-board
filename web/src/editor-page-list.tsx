import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { isPageName, pageLimit, type Page } from './model';

type PageListProps = {
  pages: Page[];
  selected?: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onMove: (id: string, index: number) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
};

export function PageList({ pages, selected, disabled, onSelect, onAdd, onRename, onMove,
  onDuplicate, onRemove }: PageListProps) {
  const [renaming, setRenaming] = useState<string>();
  const [name, setName] = useState('');
  const [menu, setMenu] = useState<string>();
  const [dragId, setDragId] = useState<string>();
  const [dragTarget, setDragTarget] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const focusAfterRename = useRef<string>(undefined);
  const full = pages.length >= pageLimit;

  useEffect(() => {
    if (renaming) {
      input.current?.focus();
      input.current?.select();
    } else if (focusAfterRename.current) {
      const row = document.getElementById(`editor-page-${focusAfterRename.current}`);
      row?.querySelector<HTMLButtonElement>('.page-option')?.focus();
      focusAfterRename.current = undefined;
    }
  }, [renaming]);

  function startRename(page: Page) {
    setMenu(undefined);
    setName(page.name);
    setRenaming(page.id);
  }

  function finishRename(save: boolean, restoreFocus = false) {
    if (renaming && save && isPageName(name.trim())) onRename(renaming, name);
    if (restoreFocus) focusAfterRename.current = renaming;
    setRenaming(undefined);
  }

  function closeDrag() {
    setDragId(undefined);
    setDragTarget(undefined);
  }

  return <section aria-labelledby="pages-title">
    <div className="side-heading">
      <h2 className="section-title" id="pages-title">Страницы</h2>
      <button type="button" className="icon-button" title={full ? 'Не более 32 страниц' : 'Добавить страницу'}
        aria-label="Добавить страницу" disabled={disabled || full} onClick={onAdd}><Icon name="plus" size={17} /></button>
    </div>
    <ul className="page-list">
      {pages.map((page, index) => {
        const editing = renaming === page.id;
        const expanded = menu === page.id;
        return <li key={page.id} id={`editor-page-${page.id}`}
          className={dragTarget === page.id && dragId !== page.id ? 'page-drop-target' : undefined}
          draggable={!disabled && !editing && !expanded && pages.length > 1}
          onDragStart={event => {
            setDragId(page.id);
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', page.id);
          }}
          onDragEnd={closeDrag}
          onDragOver={event => {
            if (!dragId) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDragTarget(page.id);
          }}
          onDrop={event => {
            if (!dragId) return;
            event.preventDefault();
            onMove(dragId, index);
            closeDrag();
          }}
          onBlur={event => {
            if (expanded && !event.currentTarget.contains(event.relatedTarget)) setMenu(undefined);
          }}
          onKeyDown={event => {
            if (!expanded || event.key !== 'Escape') return;
            event.preventDefault();
            event.currentTarget.querySelector<HTMLButtonElement>('.page-menu-trigger')?.focus();
            setMenu(undefined);
          }}>
          <div className="page-row">
            {editing ? <input ref={input} className="page-name-input" type="text" aria-label="Название страницы"
              aria-invalid={!isPageName(name.trim())} value={name} onChange={event => setName(event.currentTarget.value)}
              onBlur={() => finishRename(true)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' || (event.key === 'Enter' && isPageName(name.trim()))) {
                  event.preventDefault();
                  finishRename(event.key === 'Enter', true);
                }
              }} /> : <button type="button" className="page-option" aria-pressed={selected === page.id}
                aria-keyshortcuts="F2" title="Двойной щелчок или F2 для переименования"
                disabled={disabled} onClick={() => onSelect(page.id)} onDoubleClick={() => startRename(page)}
                onKeyDown={event => {
                  if (event.key !== 'F2') return;
                  event.preventDefault();
                  startRename(page);
                }}>
                <span>{page.name}</span>{pages.length > 1 && <Icon name="grip" size={15} className="grip" />}
              </button>}
            <button type="button" className="icon-button page-menu-trigger" title="Действия со страницей"
              aria-label={`Действия со страницей «${page.name}»`} aria-expanded={expanded}
              aria-controls={expanded ? `editor-page-actions-${page.id}` : undefined}
              disabled={disabled || editing} onClick={() => setMenu(expanded ? undefined : page.id)}>
              <Icon name="ellipsis" size={16} />
            </button>
          </div>
          {expanded && <div className="page-menu" id={`editor-page-actions-${page.id}`}>
            <button type="button" onClick={() => startRename(page)}>Переименовать</button>
            <button type="button" disabled={full} onClick={() => {
              setMenu(undefined);
              onDuplicate(page.id);
            }}>Дублировать</button>
            <button type="button" disabled={index === 0} onClick={() => onMove(page.id, index - 1)}>Переместить выше</button>
            <button type="button" disabled={index === pages.length - 1} onClick={() => onMove(page.id, index + 1)}>Переместить ниже</button>
            <button type="button" disabled={pages.length <= 1} onClick={() => {
              setMenu(undefined);
              onRemove(page.id);
            }}>Удалить</button>
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}

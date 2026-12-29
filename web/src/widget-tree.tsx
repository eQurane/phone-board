import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Icon } from './icons.tsx';
import type { Metrics, Monitoring } from './model.ts';
import { isContainer, kinds, type Layer, type Widget } from './widgets.ts';
import { editable, layerName, movableLayers, moveLayers, roots, type LayerAction, type LayerPlacement } from './widget-operations.ts';
import './widget-tree.css';

type Command = (action: LayerAction, ids?: string[]) => void;
type TreeProps = {
  widget: Widget; ids: string[]; select: (ids: string[]) => void;
  commit: (widget: Widget, ids?: string[]) => void; command: Command; canPaste?: boolean;
  metrics?: Metrics | null; monitoring?: Monitoring;
};
type Drop = { id?: string; placement: LayerPlacement };
type Menu = { x: number; y: number; ids: string[] };

const actionItems = [
  { action: 'rename', title: 'Переименовать', shortcut: 'F2' },
  { action: 'group', title: 'Сгруппировать', shortcut: 'Ctrl+G' },
  { action: 'ungroup', title: 'Разгруппировать', shortcut: 'Ctrl+Shift+G' },
  { action: 'up', title: 'Выше' },
  { action: 'down', title: 'Ниже' },
  { action: 'copy', title: 'Копировать', shortcut: 'Ctrl+C' },
  { action: 'paste', title: 'Вставить', shortcut: 'Ctrl+V' },
  { action: 'duplicate', title: 'Дублировать', shortcut: 'Ctrl+D' },
  { action: 'delete', title: 'Удалить', shortcut: 'Delete' },
] satisfies { action: keyof ReturnType<typeof layerCommands>; title: string; shortcut?: string }[];

function layerCommands(layers: Layer[], ids: string[], canPaste: boolean) {
  const selected = roots(layers, ids).filter(layer => editable(layers, layer.id));
  const moving = new Set(selected.map(layer => layer.id));
  function canReorder(up: boolean) {
    return selected.some(layer => {
      const index = layers.indexOf(layer);
      return layers.some((sibling, i) => (up ? i > index : i < index) && sibling.parent === layer.parent && !moving.has(sibling.id));
    });
  }
  return {
    rename: ids.length === 1 && selected.length === 1, group: selected.length > 0,
    ungroup: selected.some(layer => isContainer(layer.kind)), up: canReorder(true), down: canReorder(false),
    copy: ids.length > 0, paste: canPaste, duplicate: selected.length > 0, delete: selected.length > 0,
  };
}

function TreeMenu({ menu, close, layers, canPaste, command }: {
  menu: Menu; close: () => void; layers: Layer[]; canPaste: boolean; command: Command;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const allowed = layerCommands(layers, menu.ids, canPaste);
  useEffect(() => {
    const popup = ref.current!;
    popup.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - popup.offsetWidth - 4))}px`;
    popup.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - popup.offsetHeight - 4))}px`;
    (popup.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? popup).focus();
    const outside = (event: PointerEvent) => { if (!popup.contains(event.target as Node)) close(); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', close);
    };
  }, [menu, close]);

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
      (index + offset + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  return <div ref={ref} className="widget-tree-menu" role="menu" aria-label="Действия со слоями" tabIndex={-1} onKeyDown={keyboard}>
    {actionItems.map(({ action, title, shortcut }) => <button key={action} type="button" role="menuitem"
      disabled={!allowed[action]} className={action === 'delete' ? 'widget-tree-danger' : undefined}
      onClick={() => { close(); command(action, menu.ids); }}>
      <span>{title}</span>{shortcut && <kbd>{shortcut}</kbd>}
    </button>)}
  </div>;
}

function LayerStateIcon({ lock, active }: { lock: boolean; active: boolean }) {
  return <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {lock ? <><rect x="5" y="10" width="14" height="10" rx="2" />
      {active ? <path d="M8 10V7a4 4 0 0 1 8 0v3" /> : <path d="M8 10V7a4 4 0 0 1 7.5-2" />}</> :
      <><path d="M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12Z" />
        <circle cx="12" cy="12" r="2.35" />{active && <path d="M3 3l18 18" />}</>}
  </svg>;
}

export function WidgetTree({ widget, ids, select, commit, command, canPaste = false, metrics, monitoring }: TreeProps) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [draggedIds, setDraggedIds] = useState<string[]>([]);
  const [drop, setDrop] = useState<Drop>();
  const [menu, setMenu] = useState<Menu>();
  const menuSource = useRef<HTMLElement>(null);
  const children = new Map<string | undefined, Layer[]>();
  const byId = new Map(widget.layers.map(layer => [layer.id, layer]));
  for (const layer of widget.layers) {
    const list = children.get(layer.parent) ?? [];
    list.push(layer);
    children.set(layer.parent, list);
  }

  useEffect(() => {
    const parents = new Set<string>();
    for (const id of ids) {
      let parent = widget.layers.find(layer => layer.id === id)?.parent;
      while (parent && !parents.has(parent)) {
        parents.add(parent);
        parent = widget.layers.find(layer => layer.id === parent)?.parent;
      }
    }
    setCollapsed(previous => [...parents].some(id => previous.has(id)) ?
      new Set([...previous].filter(id => !parents.has(id))) : previous);
  }, [ids, widget.layers]);

  const needle = query.trim().toLocaleLowerCase();
  const matching = new Set<string>();
  if (needle) for (const layer of widget.layers) {
    if (!layerName(layer).toLocaleLowerCase().includes(needle)) continue;
    let item: Layer | undefined = layer;
    while (item && !matching.has(item.id)) {
      matching.add(item.id);
      item = item.parent ? byId.get(item.parent) : undefined;
    }
  }

  const closeMenu = useCallback(() => {
    setMenu(undefined);
    if (document.activeElement?.closest('.widget-tree-menu')) menuSource.current?.focus();
  }, []);

  function context(layer: Layer, source: HTMLElement, x: number, y: number) {
    const selected = ids.includes(layer.id) ? ids : [layer.id];
    if (selected !== ids) select(selected);
    menuSource.current = source;
    setMenu({ x, y, ids: selected });
  }

  function startDrag(event: DragEvent, layer: Layer) {
    const selected = ids.includes(layer.id) ? ids : [layer.id];
    if (selected !== ids) select(selected);
    setDraggedIds(selected);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', layer.id);
  }

  function endDrag() {
    setDraggedIds([]);
    setDrop(undefined);
  }

  function dropPosition(event: DragEvent, layer?: Layer): Drop | undefined {
    if (!draggedIds.length) return;
    let placement: LayerPlacement = 'inside';
    if (layer) {
      const box = event.currentTarget.getBoundingClientRect();
      const fraction = (event.clientY - box.top) / box.height;
      const container = isContainer(layer.kind);
      if (!container || fraction < 0.24 || fraction > 0.76) placement = fraction < 0.5 ? 'after' : 'before';
      let cursor: Layer | undefined = layer;
      while (cursor) {
        if (draggedIds.includes(cursor.id) || ((cursor !== layer || placement === 'inside') && cursor.locked)) return;
        cursor = cursor.parent ? byId.get(cursor.parent) : undefined;
      }
    }
    return { id: layer?.id, placement };
  }

  function dragOver(event: DragEvent, layer?: Layer) {
    const position = dropPosition(event, layer);
    if (!position) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (drop?.id !== position.id || drop?.placement !== position.placement) setDrop(position);
  }

  function finishDrop(event: DragEvent, target?: Layer) {
    const position = dropPosition(event, target);
    if (!position) return;
    event.preventDefault();
    const next = moveLayers(widget, draggedIds, target?.id, position.placement, { metrics, monitoring });
    if (next.widget !== widget) {
      commit(next.widget, next.ids);
      if (target && position.placement === 'inside') setCollapsed(previous => new Set([...previous].filter(id => id !== target.id)));
    }
    endDrag();
  }

  function toggleLayer(layer: Layer, field: 'hidden' | 'locked') {
    commit({ ...widget, layers: widget.layers.map(item => item === layer ? { ...layer, [field]: !layer[field] } : item) });
  }

  function renderBranch(parent: string | undefined, depth: number, hiddenAbove: boolean, lockedAbove: boolean): ReactNode {
    const siblings = [...(children.get(parent) ?? [])].reverse().filter(layer => !needle || matching.has(layer.id));
    return siblings.map(layer => {
      const name = layerName(layer);
      const container = isContainer(layer.kind);
      const hasChildren = container && !!children.get(layer.id)?.length;
      const expanded = !!needle || !collapsed.has(layer.id);
      const hidden = hiddenAbove || !!layer.hidden;
      const locked = lockedAbove || !!layer.locked;
      const canMove = editable(widget.layers, layer.id);
      const hint = drop && drop.id === layer.id ? drop.placement : undefined;
      const selectLayer = (event: MouseEvent) => select(event.shiftKey ? (ids.includes(layer.id) ?
        ids.filter(id => id !== layer.id) : [...ids, layer.id]) : [layer.id]);
      return <div key={layer.id} role="treeitem" aria-label={name} aria-selected={ids.includes(layer.id)}
        aria-expanded={hasChildren ? expanded : undefined}>
        <div className="widget-tree-row" data-hidden={hidden} data-drop={hint}
          style={{ paddingInlineStart: Math.min(42, depth * 12) }} draggable={canMove}
          onDragStart={event => startDrag(event, layer)} onDragEnd={endDrag}
          onDragOver={event => dragOver(event, layer)} onDrop={event => finishDrop(event, layer)}
          onDragLeave={event => {
            if (drop?.id === layer.id && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(undefined);
          }}
          onContextMenu={event => {
            event.preventDefault();
            const source = event.currentTarget.querySelector<HTMLElement>('.widget-tree-name')!;
            context(layer, source, event.clientX, event.clientY);
          }}>
          {hasChildren ? <button className="widget-tree-icon widget-tree-expander" type="button" aria-expanded={expanded}
            aria-label={(expanded ? 'Свернуть ' : 'Развернуть ') + name} disabled={!!needle}
            onClick={() => setCollapsed(previous => {
              const next = new Set(previous);
              if (next.has(layer.id)) next.delete(layer.id); else next.add(layer.id);
              return next;
            })}><Icon name={expanded ? 'down' : 'chevron'} size={14} /></button> : <span className="widget-tree-expander" />}
          <button className="widget-tree-name" type="button" title={`${name} · ${kinds[layer.kind]}`} onClick={selectLayer}
            onKeyDown={event => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
              event.preventDefault();
              const box = event.currentTarget.getBoundingClientRect();
              context(layer, event.currentTarget, box.left, box.bottom);
            }}>
            {container && <Icon name={layer.kind === 'group' ? 'grid' : 'grip'} size={14} />}
            <span>{name}</span>
          </button>
          <button className="widget-tree-icon" type="button" aria-label={(layer.hidden ? 'Показать ' : 'Скрыть ') + name}
            title={hiddenAbove ? 'Скрыт родительским контейнером' : layer.hidden ? 'Показать слой' : 'Скрыть слой'}
            aria-pressed={!!layer.hidden} disabled={!canMove} onClick={() => toggleLayer(layer, 'hidden')}>
            <LayerStateIcon lock={false} active={hidden} />
          </button>
          <button className="widget-tree-icon" type="button" aria-label={(layer.locked ? 'Разблокировать ' : 'Заблокировать ') + name}
            title={lockedAbove ? 'Заблокирован родительским контейнером' : layer.locked ? 'Разблокировать слой' : 'Заблокировать слой'}
            aria-pressed={!!layer.locked} disabled={lockedAbove} onClick={() => toggleLayer(layer, 'locked')}>
            <LayerStateIcon lock active={locked} />
          </button>
        </div>
        {hasChildren && expanded && <div role="group">{renderBranch(layer.id, depth + 1, hidden, locked)}</div>}
      </div>;
    });
  }

  return <section className="widget-tree">
    <h3>Слои</h3>
    <label className="widget-tree-search"><Icon name="search" size={16} />
      <input type="search" aria-label="Поиск по имени слоя" placeholder="Поиск слоёв" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div role="tree" aria-label="Слои" aria-multiselectable="true" onContextMenu={event => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, ids });
    }}>
      {renderBranch(undefined, 0, false, false)}
      {needle && !matching.size && <p className="widget-tree-empty">Слои не найдены</p>}
      {!needle && !widget.layers.length && <p className="widget-tree-empty">Добавьте слой из палитры</p>}
    </div>
    {draggedIds.length > 0 && <div className="widget-tree-root-drop" data-active={!!drop && !drop.id}
      onDragOver={event => dragOver(event)} onDrop={event => finishDrop(event)} onDragLeave={() => setDrop(undefined)}>
      В корень
    </div>}
    {menu && <TreeMenu menu={menu} close={closeMenu} layers={widget.layers} canPaste={canPaste} command={command} />}
  </section>;
}

const arrangements = [
  ['align-left', 'По левому краю', 'M4 3v18M6 7h12M6 15h8'],
  ['align-center', 'По горизонтальному центру', 'M12 3v18M4 7h16M8 15h8'],
  ['align-right', 'По правому краю', 'M20 3v18M6 7h12M10 15h8'],
  ['distribute-horizontal', 'Распределить по горизонтали', 'M4 4v16m8-16v16m8-16v16'],
  ['align-top', 'По верхнему краю', 'M3 4h18M7 6v12M15 6v8'],
  ['align-middle', 'По вертикальному центру', 'M3 12h18M7 4v16M15 8v8'],
  ['align-bottom', 'По нижнему краю', 'M3 20h18M7 6v12M15 10v8'],
  ['distribute-vertical', 'Распределить по вертикали', 'M4 4h16M4 12h16M4 20h16'],
] as const;

export function LayerActions({ widget, ids, command }: { widget: Widget; ids: string[]; command: Command }) {
  if (ids.length < 2) return null;
  const count = movableLayers(widget, ids).length;
  return <fieldset className="widget-arrangement"><legend>Выравнивание</legend>
    {arrangements.map(([action, label, path]) => <button className="icon-button" type="button" key={action}
      title={label} aria-label={label} disabled={count < (action.startsWith('distribute-') ? 3 : 2)} onClick={() => command(action)}>
      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d={path} fill="none" />
      </svg>
    </button>)}
  </fieldset>;
}

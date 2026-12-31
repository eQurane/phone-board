import { useEffect, useRef, useState } from 'react';
import type { agentClient } from './agent';
import type { DraftControls, WidgetDraft } from './editor-draft';
import { isLayout, receiveLayout, type Draft, type DraftHistory, type MetricDescriptor, type Metrics, type Monitoring } from './model';
import { duplicateWidget, fromReady, newWidget, planChange, type Library, type Widget } from './widgets';
import { WidgetView } from './widget-view';
import { WidgetBuilder } from './widget-builder';
import { ResourceLibrary, verifyFile } from './resource-library';
import { names } from './widget-fields';
import { Icon, metricIcon } from './icons';
import './widget-library.css';

type Client = ReturnType<typeof agentClient>;
type Losses = Pick<ReturnType<typeof planChange>, 'removed'>;
function describeLosses(change: Losses) {
  return change.removed.map(item => item.place + ' · слой ' + item.layer + ' · ' + names[item.field]);
}
type Actions = { client: Client; onClose: () => void; commit: (update: (draft: Draft) => Draft) => void;
  busy: boolean; setBusy: (value:boolean) => void };

export function Publications({ client, onClose, commit, busy, setBusy }: Actions) {
  const ref = useRef<HTMLDialogElement>(null);
  const [entries, setEntries] = useState<Awaited<ReturnType<Client['history']>>>([]);
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    ref.current?.showModal();
    client.history().then(setEntries).catch(e => setError(e.message));
    return () => pending.current?.abort();
  }, [client]);
  function close() {
    pending.current?.abort();
    onClose();
  }
  async function restore(version: number) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const snapshot = await client.snapshot(version, controller.signal);
      if (controller.signal.aborted) return;
      if (!isLayout(snapshot)) throw new Error('Не удалось прочитать публикацию');
      commit(current => ({ ...receiveLayout(null, snapshot), saved: current.saved }));
      close();
    } catch (e) {
      if (!controller.signal.aborted) {
        pending.current = null;
        setError(String(e));
      }
    } finally { setBusy(false); }
  }
  return <dialog className="widget-dialog publications" ref={ref} onCancel={close} aria-label="История публикаций">
    <header className="widget-toolbar"><h2>История публикаций</h2>
      <button className="icon-button" onClick={close} aria-label="Закрыть">×</button></header>
    <p>Выбранный макет заменит черновик. Панель получит его после нажатия «Применить».</p>
    {error && <p role="alert">{error}</p>}
    {entries.map(({ version, publishedAt }, i) => <div className="publication" key={version}>
      <span>№ {version} {i === 0 && '· Текущая'}</span>
      <time>{publishedAt ? new Date(publishedAt * 1000).toLocaleString('ru-RU') : 'Дата неизвестна'}</time>
      <button className="button" disabled={busy} onClick={() => void restore(version)}>В черновик</button>
    </div>)}
  </dialog>;
}

export function WidgetLibrary({ client, history, catalog, ready, metrics, monitoring, adding, onChoose, onAdd, onClose, commit, planSave, replaceFile,
  editing, setEditing, autosave, busy, setBusy }: Actions & {
  editing?: WidgetDraft; setEditing: (next?: WidgetDraft) => void; autosave: DraftControls;
  monitoring: Monitoring;
  replaceFile: (id: string, key: string) => void;
  history: DraftHistory; catalog: MetricDescriptor[]; ready: MetricDescriptor[]; metrics: Metrics | null; adding: boolean;
  onChoose: (metric: MetricDescriptor) => void; onAdd: (widget: Widget) => void;
  planSave: (widget: Widget) => Losses & { apply: () => void };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [library, setLibrary] = useState<Library>();
  const [resourcesOpen, showResources] = useState(false);
  function edit(widget?: Widget) {
    setEditing(widget && { initial: widget, current: widget });
  }
  const [deleting, remove] = useState<Widget>();
  const [replacement, replace] = useState('');
  const [filter, setFilter] = useState(adding ? 'all' : 'mine');
  const [query, search] = useState('');
  const [sort, sortBy] = useState('default');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    ref.current?.showModal();
    setError('');
    client.library().then(setLibrary).catch(e => setError(e.message || 'Не удалось загрузить библиотеку'));
  }, [client, attempt]);

  const draft = history.draft;
  if (!draft) return null;
  const widgets = library?.widgets ?? [];
  const folders = [...new Set(widgets.flatMap(w => w.folder ? [w.folder] : []))];
  const counts = new Map<string, number>();
  for (const dashboard of Object.values(draft.dashboards)) {
    for (const card of dashboard.pages.flatMap(p => p.cards)) {
      const key = card.widget?.id ?? card.metric;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  async function changeLibrary(change: (current: Library) => Promise<void>) {
    if (busy || !library) return false;
    setBusy(true);
    setError('');
    try {
      await change(library);
      return true;
    } catch (e) { setError(String(e)); return false; }
    finally { setBusy(false); }
  }
  function upload(files: File[]) {
    void changeLibrary(async current => {
      for (const file of files) {
        await verifyFile(file);
        current = await client.upload(file,current.revision);
        setLibrary(current);
      }
    });
  }
  function removeFile(id: string, key?: string) {
    return changeLibrary(async current => {
      setLibrary(await client.removeResource(current.revision,id,key));
      if (key) replaceFile(id,key);
    });
  }
  function write(next: Library, apply?: () => void) {
    return changeLibrary(async () => {
      setLibrary(await client.saveLibrary(next));
      if (apply) {
        apply();
        edit(undefined);
        remove(undefined);
        setFilter('mine');
        search('');
      }
    });
  }
  function save(widget: Widget) {
    if (!library) return;
    const plan = planSave(widget);
    const losses = describeLosses(plan);
    if (losses.length && !confirm('Будут удалены переопределения (' + losses.length + ')\n' + losses.join('\n') + '\n\nСохранить?')) return;
    void write({ ...library, widgets: [widget, ...widgets.filter(w => w.id !== widget.id)] }, plan.apply);
  }
  function toggle(id: string) {
    if (!library) return;
    const favorites = library.favorites.includes(id) ? library.favorites.filter(key => key !== id) : [...library.favorites, id];
    void write({ ...library, favorites });
  }
  function deleteWidget(widget?: Widget) {
    if (!library || !deleting) return;
    const { id } = deleting;
    void write({ ...library, widgets: widgets.filter(w => w.id !== id), favorites: library.favorites.filter(key => key !== id) },
      () => commit(current => planChange(current,id,widget).draft));
  }
  const target = widgets.find(w => w.id === replacement);
  const removal = deleting && planChange(draft, deleting.id, target);
  type Entry = { id: string; name: string; option?: MetricDescriptor; widget?: Widget };
  const entries: Entry[] = [
    ...widgets.map(widget => ({ id: widget.id, name: widget.name, widget })),
    ...ready.map(option => ({ id: option.id, name: option.label, option })),
  ];
  const visible = entries.filter(({ id, name, widget, option }) =>
    (filter === 'all' || filter === 'ready' && option || filter === 'mine' && widget
      || filter === 'favorites' && library?.favorites.includes(id) || filter === 'folder:' + widget?.folder)
    && [name, widget?.folder, option?.group].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if (sort === 'name') visible.sort((a,b) => a.name.localeCompare(b.name, 'ru'));
  if (sort === 'count') visible.sort((a,b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0));

  return <dialog ref={ref} className={'widget-dialog' + (editing ? ' fullscreen' : '')} aria-label="Библиотека виджетов"
    onClose={e => { if (e.target === e.currentTarget) onClose(); }} onCancel={e => {
      if (e.target !== e.currentTarget) return;
      if (editing || deleting || resourcesOpen || busy) e.preventDefault();
      if (!busy && resourcesOpen) showResources(false);
      if (!busy && deleting) remove(undefined);
    }}>
    {error && <div className="notice error-notice" role="alert">{error}
      {!library && <button className="button" onClick={() => retry(n => n + 1)}>Загрузить библиотеку повторно</button>}
    </div>}
    {resourcesOpen && library ? <ResourceLibrary {...{library,history,upload,busy}} remove={removeFile} close={() => showResources(false)} />
    : editing ? <WidgetBuilder draft={editing} setDraft={setEditing} autosave={autosave} catalog={catalog} metrics={metrics} monitoring={monitoring}
      pages={(['portrait','landscape'] as const).flatMap(view => draft.dashboards[view].pages.map((page,i) =>
        ({id:page.id,name:(view === 'portrait' ? 'Вертикально' : 'Горизонтально') + ' · ' + (i+1) + '. ' + page.name})))}
      resources={library?.resources ?? []} upload={upload}
      count={counts.get(editing.current.id) ?? 0} folders={folders} onSave={save} busy={busy || !library || autosave.transferring || autosave.disconnected}
      onBack={() => { edit(undefined); setError(''); }} />
    : deleting && removal ? <section className="widget-delete" inert={busy}>
      <h2>Удалить «{deleting.name}»?</h2>
      <p>Связанные карточки · {removal.uses.length}</p>
      <ul>{removal.uses.map((place,i) => <li key={i}>{place}</li>)}</ul>
      {!!removal.uses.length && <select aria-label="Замена" value={replacement} onChange={e => replace(e.target.value)}>
        <option value="">Удалить вместе с карточками</option>
        {widgets.filter(w => w !== deleting).map(w => <option key={w.id} value={w.id}>Заменить на «{w.name}»</option>)}
      </select>}
      {!!removal.removed.length && <><p>Будут потеряны переопределения · {removal.removed.length}</p>
        <ul>{describeLosses(removal).map((name,i) => <li key={i}>{name}</li>)}</ul></>}
      <footer className="widget-toolbar">
        <button className="button" onClick={() => remove(undefined)}>Отмена</button>
        <button className="button" onClick={() => deleteWidget(target)}>{target ? 'Заменить во всех карточках' :
          removal.uses.length ? 'Удалить вместе с карточками' : 'Удалить виджет'}</button>
      </footer>
    </section> : <>
      <header className="widget-toolbar">
        <h2>{adding ? 'Добавить карточку' : 'Библиотека виджетов'}</h2>
        <button className="button" disabled={!library || busy} onClick={() => showResources(true)}>Ресурсы</button>
        <button className="button primary-button" disabled={!library || busy} onClick={() => edit(newWidget())}>+ Создать виджет</button>
        <button className="icon-button" onClick={onClose} disabled={busy} aria-label="Закрыть">×</button>
      </header>
      <div className="widget-tools">
        <input type="search" placeholder="Поиск виджетов" value={query} onChange={e => search(e.target.value)} />
        <select aria-label="Раздел" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">Все виджеты</option><option value="ready">Готовые виджеты</option>
          <option value="mine">Мои виджеты</option><option value="favorites">Избранное</option>
          {folders.map(name => <option value={'folder:' + name} key={name}>Папка · {name}</option>)}
        </select>
        <select aria-label="Сортировка" value={sort} onChange={e => sortBy(e.target.value)}>
          <option value="default">По умолчанию</option><option value="name">По названию</option>
          <option value="count">По использованию</option>
        </select>
      </div>
      <div className="widget-gallery" inert={busy}>
        {!visible.length && <p>{filter === 'mine' && !query ? 'Создайте виджет или выберите готовый за основу.' : 'Ничего не найдено'}</p>}
        {visible.map(({ id, name, option, widget }) => {
          const favorite = library?.favorites.includes(id);
          const specialized = id === 'media.mixer' || id === 'discord.voice';
          const template = widget ?? fromReady(option!);
          return <article key={id}>
            <button className="widget-preview" disabled={!adding && specialized} onClick={() => {
              if (adding) widget ? onAdd(widget) : onChoose(option!);
              else edit(template);
            }}>
              <div>{option && !option.intervals
                ? <Icon name={metricIcon(id, option.group)} size={44} style={{ color: option.color }} />
                : <WidgetView widget={template} metrics={metrics} monitoring={monitoring} />}</div>
              <strong>{name}</strong>
            </button>
            <div className="widget-meta">
              <small>{option ? 'Готовый' : widget?.folder || 'Мой'} · Карточек {counts.get(id) ?? 0}</small>
              <button className="icon-button" title="Избранное" aria-pressed={!!favorite} onClick={() => toggle(id)}>{favorite ? '★' : '☆'}</button>
            </div>
            <footer>
              {widget ? <>
                <button title="Изменить или переименовать" onClick={() => edit(widget)}>Изменить</button>
                <button onClick={() => save(duplicateWidget(widget))}>Дублировать</button>
                <button onClick={() => { remove(widget); replace(''); }} title="Удалить виджет"><Icon name="trash" size={15} /></button>
              </> : specialized ? <small>Настройки в карточке</small>
                : <button onClick={() => edit(template)}>Создать на основе</button>}
            </footer>
          </article>;
        })}
      </div>
    </>}
  </dialog>;
}

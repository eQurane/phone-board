import { useMemo, useRef, useState } from 'react';
import type { DraftHistory } from './model';
import { isFont, isImage, layerName, resourceUses, type Layer, type Library, type Resource } from './widgets';
import { useResource } from './resource-view';

const images = '.png,.jpg,.jpeg,.webp,.svg';
const fonts = '.ttf,.otf';
export type Upload = (files: File[]) => void;

export async function verifyFile(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('Размер файла превышает 16 МиБ · ' + file.name);
  try {
    if (/\.(ttf|otf)$/i.test(file.name)) {
      await new FontFace('Preview', await file.arrayBuffer()).load();
    } else {
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
      } finally { URL.revokeObjectURL(url); }
    }
  } catch {
    throw new Error('Не удалось открыть файл · ' + file.name);
  }
}

function UploadButton({ upload, accept }: { upload: Upload; accept?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input hidden type="file" ref={input} aria-label="Загрузить ресурсы" multiple accept={accept ?? images + ',' + fonts}
      onChange={event => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (files.length) upload(files);
      }} />
    <button className="button" onClick={() => input.current?.click()}>+ Загрузить</button>
  </>;
}

function ResourceOptions({ items }: { items: Resource[] }) {
  const counts = new Map<string,number>();
  for (const {name} of items) counts.set(name, (counts.get(name) ?? 0) + 1);
  return items.map(({id,name}) => <option key={id} value={id}>
    {counts.get(name) === 1 ? name : name + ' · ' + id.slice(0,8)}
  </option>);
}

export function ResourceField({ layer, resources, upload, update }: {
  layer: Layer; resources: Resource[]; upload: Upload; update: (patch: Partial<Layer>) => void;
}) {
  const image = isImage(layer.kind);
  if (!image && layer.kind !== 'text' && layer.kind !== 'value') return null;
  const options = resources.filter(item => isFont(item.id) !== image);
  return <div className="resource-field">
    <label>{image ? 'Файл изображения' : 'Шрифт'}
      <select value={layer.resource ?? ''} onChange={event => update({resource:event.target.value || undefined})}>
        <option value="" disabled={image}>{image ? 'Выберите файл' : 'Системный'}</option>
        <ResourceOptions items={options} />
      </select>
    </label>
    <UploadButton upload={upload} accept={image ? images : fonts} />
  </div>;
}

function Sample({ item }: { item: Resource }) {
  const view = useResource(item.id);
  return <div className="resource-sample" aria-hidden>
    {view?.failed ? <small>Файл недоступен</small> : view?.family
      ? <span style={{fontFamily:view.family}}>Аа 123</span>
      : view?.url && <img src={view.url} alt="" />}
  </div>;
}

function usage(library: Library, history: DraftHistory, id: string) {
  const places: string[] = [];
  const describe = (layers: Layer[], name: string) => layers.forEach((layer,i) => {
    if (layer.resource === id) places.push(name + ' · ' + (i + 1) + '. ' + layerName(layer));
  });
  library.widgets.forEach((widget,i) => describe(widget.layers,
    'Виджет ' + (i + 1) + ' · ' + (widget.folder ? widget.folder + ' / ' : '') + widget.name));
  return places.concat(resourceUses(history,id));
}

export function ResourceLibrary({ library, history, upload, close, remove, busy }: {
  library: Library; history: DraftHistory; upload: Upload; close: () => void; busy: boolean;
  remove: (id: string, replacement?: string) => Promise<boolean>;
}) {
  const [selected, select] = useState<Resource>();
  const [replacement, replace] = useState('');
  const items = library.resources ?? [];
  const uses = useMemo(() => selected ? usage(library,history,selected.id) : [], [library,history,selected]);
  if (selected) {
    const options = items.filter(item => item.id !== selected.id && isFont(item.id) === isFont(selected.id));
    return <section className="widget-delete" inert={busy}>
      <h2>Удалить «{selected.name}»? <small>{selected.id.slice(0,8)}</small></h2>
      <p>Сохранённые публикации останутся без изменений. Панель обновится после «Применить».</p>
      {!!uses.length && <>
        <strong>Места использования · {uses.length}</strong>
        <ul>{uses.map((place,i) => <li key={i}>{place}</li>)}</ul>
        <select aria-label="Заменить на" value={replacement} onChange={event => replace(event.target.value)}>
          <option value="">Выберите замену во всех виджетах</option>
          <ResourceOptions items={options} />
        </select>
        {!options.length && <p>Нажмите «Отмена» и загрузите в библиотеку другой файл того же типа.</p>}
      </>}
      <footer className="widget-toolbar">
        <button className="button" onClick={() => select(undefined)}>Отмена</button>
        <button className="button primary-button" disabled={!!uses.length && !replacement}
          onClick={async () => { if (await remove(selected.id,replacement || undefined)) select(undefined); }}>
          {uses.length ? 'Заменить и удалить' : 'Удалить ресурс'}
        </button>
      </footer>
    </section>;
  }
  return <>
    <header className="widget-toolbar" inert={busy}>
      <h2>Библиотека ресурсов</h2>
      <button className="button" onClick={close}>К виджетам</button>
      <UploadButton upload={upload} />
    </header>
    <p>{busy ? 'Сохранение…' : 'Изображения и иконки PNG, JPEG, WebP, SVG · Шрифты TTF, OTF · До 16 МиБ на файл'}</p>
    <div className="widget-gallery" inert={busy}>
      {!items.length && <p>Загрузите файлы, чтобы выбирать их в свойствах слоёв.</p>}
      {items.map(item => <article key={item.id}>
        <Sample item={item} />
        <div className="widget-meta">
          <strong>{item.name}</strong>
          <button className="icon-button" aria-label={'Удалить ' + item.name}
            onClick={() => { replace(''); select(item); }}>×</button>
        </div>
        <small>{isFont(item.id) ? 'Шрифт' : 'Изображение или иконка'} · {item.id.slice(0,8)}</small>
      </article>)}
    </div>
  </>;
}

import { useEffect, useRef, useState } from 'react';
import type { agentClient } from './agent';
import { verifyFile } from './resource-library';
import { isLayout, layoutForPublication, orientations, type AgentState, type Layout, type Dashboard, type Draft, type ViewOrientation } from './model';
import type { PageSelection, Workspace } from './editor-draft';
import { validWidget, type Library, type Resource, type Widget } from './widgets';

type Attachment = { resource: Resource; bytes: string };
type Preferences = {
  panel:NonNullable<AgentState['panelSettings']>['values'];
  windows:NonNullable<AgentState['windows']>;
  usb:NonNullable<AgentState['usbSettings']>;
  editor:NonNullable<AgentState['editorSettings']>;
  behavior:{pin:boolean; home:boolean; power:boolean};
};
type Sections = {layout:boolean; settings:boolean};
const both = {layout:true,settings:true};
export type PackageSelection = ({type:'configuration'} & Sections) | {type:'widget'; id:string} | {type:'dashboard'; orientation:ViewOrientation};
export type PackageImport = {revision:number; widgets:Widget[]; files:Attachment[]; draft?:Workspace; settings?:Preferences; confirm_autostart?:boolean};
export type CheckedPackage = { data: {type:'configuration'; layout?:Layout; settings?:Preferences} | { type:'widget'; widget:Widget } |
  { type:'dashboard'; orientation:ViewOrientation; dashboard:Dashboard }; files:Attachment[]; layoutError:string|null };
const titles = {portrait:'Вертикальный',landscape:'Горизонтальный'};

// Page and card IDs share their respective namespaces across orientations.
function resolveIds(incoming:Dashboard, retained:Dashboard) {
  function replacements(ids:string[], occupied:string[]) {
    const used = new Set([...ids,...occupied]);
    const map = new Map<string,string>();
    for (const id of ids) {
      if (!occupied.includes(id)) continue;
      let n = 1;
      while (used.has('import-'+n)) n++;
      map.set(id,'import-'+n);
      used.add('import-'+n);
    }
    return (id:string)=>map.get(id) ?? id;
  }
  const pages = (d:Dashboard)=>d.pages.map(p=>p.id);
  const cards = (d:Dashboard)=>d.pages.flatMap(p=>p.cards.map(c=>c.id));
  const pageId = replacements(pages(incoming),pages(retained));
  const cardId = replacements(cards(incoming),cards(retained));
  for (const page of incoming.pages) {
    page.id = pageId(page.id);
    if (page.responsiveOrder) page.responsiveOrder = page.responsiveOrder.map(cardId);
    for (const card of page.cards) {
      card.id = cardId(card.id);
      if (card.navigation?.targetPageId) card.navigation.targetPageId = pageId(card.navigation.targetPageId);
      for (const layer of card.widget?.layers ?? []) {
        if (layer.targetPageId) layer.targetPageId = pageId(layer.targetPageId);
      }
    }
  }
}

function availableName(name:string, items:{name:string}[], file=false) {
  const names = new Set(items.map(item=>item.name.trim().toLowerCase()));
  const dot = file ? name.lastIndexOf('.') : -1;
  const base = dot < 0 ? name : name.slice(0,dot);
  const ext = dot < 0 ? '' : name.slice(dot);
  let candidate = name;
  for (let n=2; names.has(candidate.trim().toLowerCase()); n++) {
    const suffix = ' ('+n+')'+ext;
    candidate = [...base].slice(0,(file ? 255 : 32)-suffix.length).join('')+suffix;
  }
  return candidate;
}

type Plan = {
  additions:PackageImport; changes:string[]; title:string; draft?:Workspace;
  configuration?:boolean; settings?:Preferences; layoutError?:string|null;
};

async function prepareImport({data,files,layoutError}:CheckedPackage, library:Library, current:Draft, pages:PageSelection, active:ViewOrientation):Promise<Plan> {
  const additions:PackageImport = { revision:library.revision, widgets:[], files:[] };
  const resources = [...library.resources ?? []];
  const widgets = [...library.widgets];
  const signature = ({id,name,...rest}:Widget) => JSON.stringify(rest);
  const existing = new Map(widgets.map(widget=>[signature(widget),widget]));
  const changes:string[] = [];
  function describe(kind:string, original:string, result:string, reuse:boolean) {
    changes.push(kind+' · '+original+(original===result ? '' : ' → '+result)+(reuse ? ' · уже есть' : ' · добавить'));
  }
  for (const {resource,bytes} of files) {
    const binary = atob(bytes);
    const buffer = new Uint8Array(binary.length);
    for (let i=0;i<binary.length;i++) buffer[i] = binary.charCodeAt(i);
    const type = resource.id.endsWith('.svg') ? 'image/svg+xml' : '';
    await verifyFile(new File([buffer],resource.name,{type}));
    const old = resources.find(item=>item.id===resource.id);
    const name = old?.name ?? availableName(resource.name,resources,true);
    describe('Ресурс',resource.name,name,!!old);
    const item = old ?? {...resource,name};
    if (!old) resources.push(item);
    additions.files.push({resource:item,bytes});
  }
  function include(widget:Widget) {
    if (!validWidget(widget)) throw Error('Некорректный виджет');
    const content = signature(widget);
    const old = existing.get(content);
    const result = old ?? {...widget,id:crypto.randomUUID(),name:availableName(widget.name,widgets)};
    describe('Виджет',widget.name,result.name,!!old && !additions.widgets.includes(old));
    if (!old) {
      additions.widgets.push(result);
      widgets.push(result);
      existing.set(content,result);
    }
    return result;
  }
  if (data.type==='widget') {
    include(data.widget);
    return {additions,changes,title:'Виджет'};
  }
  function linkWidgets(dashboard:Dashboard) {
    for (const page of dashboard.pages) {
      for (const card of page.cards) if (card.widget) card.widget = include(card.widget);
    }
  }
  if (data.type==='configuration') {
    const plan:Plan = {additions,changes,title:'Конфигурация',configuration:true,settings:data.settings};
    if (data.layout) {
      validateLayout(data.layout);
      const layout = {...data.layout,version:current.saved.version};
      const {portrait,landscape} = layout.dashboards;
      linkWidgets(portrait);
      linkWidgets(landscape);
      plan.layoutError = layoutError ?? layoutProblem(layout);
      if (plan.layoutError) {
        if (!plan.settings) throw Error(plan.layoutError);
        return plan;
      }
      plan.draft = {layout,view:active,pages:{portrait:portrait.pages[0].id,landscape:landscape.pages[0].id}};
      plan.changes = [...new Set(changes)];
    }
    return plan;
  }
  const {orientation:view,dashboard} = data;
  resolveIds(dashboard,current.dashboards[view==='portrait' ? 'landscape' : 'portrait']);
  linkWidgets(dashboard);
  const layout = layoutForPublication({...current,dashboards:{...current.dashboards,[view]:dashboard}});
  validateLayout(layout);
  const draft:Workspace = {layout,view,pages:{...pages,[view]:dashboard.pages[0].id}};
  return {additions,changes:[...new Set(changes)],draft,title:titles[view]+' дашборд'};
}

function layoutProblem(layout:Layout) {
  if (!isLayout(layout)) return 'Проверьте обе ориентации макета.';
  if (new Blob([JSON.stringify(layout)]).size>1024*1024) return 'Размер макета превышает 1 МиБ.';
}

function validateLayout(layout:Layout) {
  const problem = layoutProblem(layout);
  if (problem) throw Error(problem);
}

export async function downloadPackage(client:ReturnType<typeof agentClient>,selection:PackageSelection,name:string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await client.exportPackage(selection));
  link.download = name+'.phoneboard';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function Packages({client,busy,setBusy,onClose,current,pages,view,onImport}:{
  current:Draft; pages:PageSelection; view:ViewOrientation; onImport:(draft:Workspace)=>void;
  client:ReturnType<typeof agentClient>; busy:boolean; setBusy:(busy:boolean)=>void; onClose:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [library,setLibrary] = useState<Library>();
  const [id,select] = useState('');
  const [sections,setSections] = useState(both);
  const [orientation,orient] = useState(view);
  const [plan,setPlan] = useState<Plan>();
  const [chosen,choose] = useState(both);
  const [autostart,confirmStartup] = useState(false);
  const settings = chosen.settings ? plan?.settings : undefined;
  const draft = chosen.layout ? plan?.draft : undefined;
  const includeMaterials = !plan?.configuration || !!draft;
  const [error,setError] = useState('');
  useEffect(()=>{
    dialog.current?.showModal();
    client.library().then(value=>{setLibrary(value); select(value.widgets[0]?.id ?? '');}).catch(e=>setError(e.message));
  },[client]);
  async function run(action:()=>Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  function download(selection:PackageSelection,name:string) {
    void run(()=>downloadPackage(client,selection,name));
  }
  return <dialog ref={dialog} className="widget-dialog publications packages" aria-label="Пакеты"
    onCancel={event=>busy ? event.preventDefault() : onClose()}>
    <header className="widget-toolbar"><h2>Пакеты</h2>
      <button className="icon-button" disabled={busy} onClick={onClose} aria-label="Закрыть">×</button></header>
    {library && <>
      {!plan && <>
      <p>Макет и дашборд из публикации на ПК № {current.saved.version}</p>
      <div className="widget-tools" role="group" aria-label="Экспорт конфигурации">
        <label><input type="checkbox" checked={sections.layout} onChange={e=>setSections({...sections,layout:e.target.checked})}/>Макет</label>
        <label><input type="checkbox" checked={sections.settings} onChange={e=>setSections({...sections,settings:e.target.checked})}/>Настройки</label>
        <button className="button" disabled={busy || !(sections.layout || sections.settings)}
          onClick={()=>download({type:'configuration',...sections},'configuration')}>Экспортировать конфигурацию</button>
      </div>
      <div className="widget-tools">
        <select aria-label="Ориентация дашборда" value={orientation} onChange={e=>orient(e.target.value as ViewOrientation)}>
          {Object.entries(titles).map(([key,title])=><option key={key} value={key}>{title}</option>)}
        </select>
        <button className="button" disabled={busy} onClick={()=>download({type:'dashboard',orientation},orientation)}>Экспортировать дашборд</button>
      </div>
      {id && <div className="widget-tools">
        <select aria-label="Виджет из библиотеки" value={id} onChange={e=>select(e.target.value)}>
          {library.widgets.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <button className="button" disabled={busy} onClick={()=>download({type:'widget',id},'widget')}>Экспортировать виджет</button>
      </div>}
      </>}
      <label className="publication">Открыть пакет
        <input type="file" accept=".phoneboard" disabled={busy} onChange={event=>{
          const file = event.target.files?.[0];
          event.target.value = '';
          setPlan(undefined);
          if (file) void run(async()=>{
            const next = await prepareImport(await client.checkPackage(file),library,current,pages,view);
            choose({layout:!!next.draft,settings:!!next.settings});
            confirmStartup(false);
            setPlan(next);
          });
        }}/>
      </label>
    </>}
    {error && <div role="alert">{error}</div>}
    {plan && <>
      <strong>{plan.title} · формат 1 совместим</strong>
      <button className="button" disabled={busy}
        onClick={()=>download({type:'configuration',...both},'before-import')}>Сохранить текущую конфигурацию</button>
      {plan.configuration && <div role="group" aria-label="Импорт конфигурации" className="widget-tools">
        <label><input type="checkbox" disabled={!plan.draft || busy} checked={chosen.layout}
          onChange={e=>choose({...chosen,layout:e.target.checked})}/>Макет</label>
        <label><input type="checkbox" disabled={!plan.settings || busy} checked={chosen.settings}
          onChange={e=>{choose({...chosen,settings:e.target.checked});confirmStartup(false);}}/>Настройки</label>
      </div>}
      <div className="package-details">
      {plan.layoutError && <p role="alert">Макет недоступен. {plan.layoutError}</p>}
      {plan.configuration && draft && <p>Обе ориентации и сбор данных заменят черновик. Проверьте результат в Live Preview перед «Применить».
        {(['portrait','landscape'] as const).map(key=><span key={key}><br/>{titles[key]} · {draft.layout.dashboards[key].pages.map(p=>p.name).join(', ')}</span>)}</p>}
      {settings && <>
        <p>Сразу применятся настройки экрана, поведения панели, сетки редактора и запуска агента.
          Поворот · {orientations[settings.panel.orientation]}. Яркость · {settings.panel.brightness ? settings.panel.brightness+'%' : 'системная'}.</p>
        <p>Системные изменения Android подтвердите отдельно в разделе «Телефон → Поведение панели».</p>
        {settings.windows.autostart ? <label><input type="checkbox" disabled={busy} checked={autostart}
          onChange={e=>confirmStartup(e.target.checked)}/>Разрешить включение автозапуска Windows</label>
          : <p>Автозапуск Windows будет выключен.</p>}
      </>}
      {!plan.configuration && plan.draft && <p>В черновике будут заменены страницы этой ориентации. Вторая ориентация сохранится.
        Публикация изменится после «Применить». Страницы пакета — {plan.draft.layout.dashboards[plan.draft.view].pages.map(p=>p.name).join(', ')}.</p>}
      {includeMaterials && plan.changes.map((text,i)=><p key={i}>{text}</p>)}
      </div>
      <footer className="widget-tools">
        <button className="button" disabled={busy} onClick={onClose}>Отмена</button>
        <button className="button primary-button" disabled={busy || (plan.configuration && !draft && !settings)} onClick={()=>void run(async()=>{
          const materials = includeMaterials ? plan.additions : {revision:plan.additions.revision,widgets:[],files:[]};
          await client.importPackage({...materials,draft,settings,confirm_autostart:autostart});
          if (draft) onImport(draft);
          onClose();
        })}>Импортировать</button>
      </footer>
    </>}
  </dialog>;
}

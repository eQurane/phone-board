import { createContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PreviewRequest } from './editor-draft';
import { isLayout, layoutForPublication, type AgentState, type Dashboard, type Draft, type ViewOrientation } from './model';
import { planChange, type Widget } from './widgets';
import { adaptWidgetLinks } from './navigation-cards';
import { defaultPageCanvas } from './page-canvas';
import { defaultWorkspace } from './page-appearance';
import { observePageInteraction } from './page-interaction';

export const BuilderPreview = createContext<ReactNode>(null);

function standalone(widget: Widget, size: string, color: string, view: ViewOrientation): Dashboard {
  const [width, height] = size.split('×').map(Number);
  return {
    workspace: { ...defaultWorkspace, showBrand:false, showStatus:false, padding:0, cardRadius:0 },
    pages: [{
      id:'preview-'+view, name:widget.name,
      canvas:{ ...defaultPageCanvas(view), width, height, letterboxColor:color },
      appearance:{background:{kind:'solid',color},cardOpacity:0},
      cards:[{
        id:'widget-'+view, metric:'widget', widget:adaptWidgetLinks(widget,[]), label:widget.name,
        bar:false, color:'#87e9c7', rect:{x:0,y:0,w:1000,h:1000},
      }],
    }],
  };
}

export function useLivePreview(agent: AgentState | null, draft: Draft | null, view: ViewOrientation,
  page: string | undefined, widget: Widget | undefined, disabled: boolean,
  send: (request: PreviewRequest) => void, error: string) {
  const [follow, setFollow] = useState(true);
  const [size, setSize] = useState('360×200');
  const [color, setColor] = useState('#111417');
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const last = useRef('');
  const session = agent?.panelSession;
  const live = agent?.live;
  const run = live?.run ?? undefined;
  const canUpdate = !!run && !live?.returning && !live?.applying && !disabled && !!session;
  const linked = widget && draft && Object.values(draft.dashboards)
    .some(d => d.pages.some(p => p.cards.some(c => c.widget?.id === widget.id)));

  useEffect(() => {
    if (!run) {
      setFollow(true);
      setEditing(false);
      setInvalid(false);
      return;
    }
    const interaction = observePageInteraction(window, setEditing);
    return () => interaction.dispose();
  }, [run]);

  function update(force = false) {
    if (!session || !draft) return;
    const layout = layoutForPublication(widget && linked ? planChange(draft,widget.id,widget).draft : draft);
    if (follow) layout.orientation = view;
    if (widget && !linked) layout.dashboards = {
      portrait: standalone(widget,size,color,'portrait'), landscape: standalone(widget,size,color,'landscape'),
    };
    const selected = widget && !linked ? 'preview-'+view : page;
    const valid = isLayout(layout);
    setInvalid(!valid);
    if (!valid) return;
    const key = JSON.stringify([layout,selected]);
    if (force || key !== last.current) {
      last.current = key;
      send({session,run,layout,page:selected});
    }
  }

  // Saving a draft on a timer never drives the phone. Wait for the final
  // pointer handler and any builder state it commits before serializing.
  useEffect(() => {
    if (!canUpdate || editing) return;
    const timer = window.setTimeout(() => update(), 40);
    return () => window.clearTimeout(timer);
  }, [canUpdate, editing, run, draft, view, page, widget, follow, size, color]);

  const status = !session ? 'Нет связи с телефоном' : !live?.supported ? 'Обновите APK или Android System WebView'
    : live.returning ? 'Возврат к публикации' : live.applying ? 'Ожидание применения'
    : run && agent?.panelVisible === false ? 'Панель свёрнута' : 'Телефон подключён';
  return <div className="live-controls">
    <button type="button" className="button" aria-pressed={!!run}
      title="На телефоне доступны реальные команды плеера, микшера и Discord"
      disabled={disabled || !session || !live?.supported || live.returning || (!run && !agent?.delivery?.confirmed)}
      onClick={() => {
        if (run && session) send({session,run});
        else update(true);
      }}>{run ? 'Завершить Live Preview' : 'Live Preview'}</button>
    <span role="status">{status}</span>
    {!!run && <label><input type="checkbox" disabled={disabled} checked={follow} onChange={e=>setFollow(e.target.checked)} />
      Следовать за редактором</label>}
    {!!run && widget && !linked && <>
      <label>Размер карточки на телефоне
        <select value={size} onChange={e=>setSize(e.target.value)}>
          {['360×200','240×240','480×160','320×480','640×360'].map(s=><option key={s}>{s}</option>)}
        </select>
      </label>
      <label>Фон холста<input type="color" value={color} onChange={e=>setColor(e.target.value)} /></label>
    </>}
    {live?.failed && <span role="alert">Ошибка Live Preview <button className="text-button"
      onClick={()=>update(true)}>Повторить</button></span>}
    {(error || invalid) && <span role="alert">{invalid ? 'Проверьте заполнение полей' : error}</span>}
  </div>;
}

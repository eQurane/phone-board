import {useEffect,useState,type ReactNode} from 'react';
import type {agentClient} from './agent';
import {downloadPackage} from './packages';

const categories = {
  Profile:'Профиль и ключи', Resources:'Ресурсы', Tools:'Platform Tools',
  Link:'Ярлык Windows', Temp:'Кеш и журналы', Other:'Прочие файлы',
};
type Report = {files:{category:keyof typeof categories;path:string;bytes:number}[]; errors:string[]};

export function Storage({client,busy,perform,children}:{
  children:ReactNode;
  client:ReturnType<typeof agentClient>;
  busy:boolean;
  perform:(action:()=>Promise<unknown>,success:string)=>Promise<void>;
}) {
  const [report,show] = useState<Report>();
  const [stage,setStage]=useState<'view'|'confirm'|'done'>('view');
  function run(action?:'open'|'clear'|'reset'|'erase',success='') {
    void perform(async()=>{
      const next:Report = await client.storage(action);
      if(action!=='open') {
        show(next);
        if(action==='erase') setStage('done');
        if(next.errors.length) throw Error('Проверьте оставшиеся пути.');
      }
    },success);
  }
  useEffect(()=>run(),[]);
  if(stage==='confirm') return <>
    <h3>Удалить все данные с ПК?</h3>
    <p>Агент закроется. Профиль, ключи привязки, подключение Discord, история, черновики, библиотеки, ярлык и загруженный ADB будут удалены. Потребуется новое сопряжение.</p>
    <p>EXE, экспорты, сторонний ADB, ключи отладки, приложение и данные Android останутся. Экспорт содержит опубликованный макет и настройки без черновиков.</p>
    <button className="button dialog-action" disabled={busy} onClick={()=>void perform(()=>
      downloadPackage(client,{type:'configuration',layout:true,settings:true},'before-removal'),'Проверьте сохранённый файл перед удалением.')}>Экспортировать конфигурацию</button>
    <p>Верните системные параметры Android до удаления. После него агент потеряет исходные значения.</p>
    {children}
    <button className="button dialog-action" disabled={busy} onClick={()=>setStage('view')}>Отмена</button>
    <button className="button dialog-action revoke-button" disabled={busy} onClick={()=>run('erase')}>Подтвердить удаление с ПК</button>
  </>;
  return <div className="storage">
    {stage==='done' && <p role="status">{report?.errors.length ? 'Удаление выполнено частично.' : 'Данные Phone Board удалены.'} Агент завершает работу. Можно закрыть вкладку.</p>}
    {report && Object.entries(categories).map(([category,label])=>{
      const files=report.files.filter(f=>f.category===category);
      return <details key={category} open={category==='Profile' || (stage==='done' && !!files.length)}>
        <summary>{label} <strong>{files.reduce((n,f)=>n+f.bytes,0)} Б</strong></summary>
        {files.map(file=><p key={file.path}>{file.path}</p>)}
      </details>;
    })}
    {report?.errors.map(reason=><p role="alert" key={reason}>{reason}</p>)}
    {stage==='view' && <>
    <button className="button dialog-action" disabled={busy} onClick={()=>run('open')}>Открыть папку данных</button>
    <p>Удаляются только временные файлы. Привязка, настройки, макеты, черновики и библиотеки сохранятся.</p>
    <button className="button dialog-action" disabled={busy} onClick={()=>run('clear','Кеш и журналы очищены.')}>Очистить кеш и журналы</button>
    <p>Сброс вернёт настройки панели и редактора по умолчанию, отключит автозапуск Windows и включит открытие по USB. Привязка, Discord, макеты, история, черновики, библиотеки и ADB сохранятся.</p>
    <button className="button dialog-action" disabled={busy} onClick={()=>{
      if(confirm('Сбросить настройки и вернуть прежние параметры питания подключённого телефона?')) run('reset','Настройки на ПК сброшены.');
    }}>Сбросить настройки</button>
    {children}
    <button className="button dialog-action revoke-button" disabled={busy || !report} onClick={()=>setStage('confirm')}>Удалить все данные с ПК</button>
    </>}
  </div>;
}

import type { AgentState } from './model';

const reasons = {
  space: 'На телефоне недостаточно места. Освободите место и повторите передачу.',
  storage: 'Телефон не смог записать файлы. Проверьте хранилище.',
  resource: 'Ресурс недоступен. Восстановите файл на ПК.',
  checksum: 'Проверка целостности не прошла. Проверьте файлы на ПК.',
  incompatible: 'Обновите агент и приложение Phone Board до 0.8.',
  network: 'Передача прервалась. Проверьте USB.',
};

function amount(bytes: number, total: number) {
  const scale = total >= 1048576 ? 1048576 : total >= 1024 ? 1024 : 1;
  const unit = scale === 1048576 ? 'МБ' : scale === 1024 ? 'КБ' : 'Б';
  const format = (n: number) => (n / scale).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
  return `${format(bytes)} из ${format(total)} ${unit}`;
}

export function DeliveryStatus({ agent, version, retry }: {
  agent: AgentState; version: number; retry?: () => void;
}) {
  const delivery = agent.delivery;
  if (!delivery) return null;
  const { applied, saved, confirmed } = delivery;
  const current = version === agent.layout.version;
  const progress = current && delivery.progress;
  const error = agent.upgradeRequired ? 'incompatible' : current && delivery.error;
  const synced = !agent.live?.run && current && confirmed && applied === version && agent.connected;
  const stage = agent.upgradeRequired ? 'Требуется обновление APK'
    : !agent.connected ? 'Ожидание подключения'
    : error ? 'Ошибка доставки'
    : agent.live?.run && confirmed ? 'Live Preview'
    : synced ? 'Синхронизировано'
    : current && delivery.ready ? 'Ожидание применения'
    : !progress ? 'Получение макета'
    : progress.files < progress.totalFiles ? 'Передача ресурсов' : 'Проверка и запись';
  const number = (v: number | null) => v == null ? '—' : '#' + v;
  return <details className="delivery-status">
    <summary className={synced ? 'synced' : error ? 'failed' : ''}>{stage}</summary>
    <dl>
      <dt>Опубликовано на ПК</dt><dd>{number(version)}</dd>
      <dt>Сохранено на телефоне</dt><dd>{number(saved)}</dd>
      <dt>Применено на телефоне</dt><dd>{number(applied)}</dd>
      {progress && <>
        <dt>Передача ресурсов</dt><dd>{progress.files} из {progress.totalFiles}</dd>
        <dt>Объём</dt><dd>{amount(progress.bytes, progress.totalBytes)}</dd>
      </>}
    </dl>
    {error && <div role="alert">
      <span>{reasons[error]}</span>
      {delivery.retry > 0 && <span> Интервал повтора {delivery.retry} с.</span>}
      {retry && <button className="text-button" onClick={retry}>Повторить</button>}
    </div>}
  </details>;
}

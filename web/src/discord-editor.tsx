import { defaultDiscordParts, partLabels, type DiscordPanelState, type DiscordPart } from './discord';
import { Icon } from './icons';

// Only imported by the editor. Samples are never part of a layout or the Android bundle.
export const demoDiscord: DiscordPanelState = {
  status: 'connected', revision: 0, username: 'Алекс', guild: 'Команда', channel: 'Общий',
  mute: false, deaf: false, volume: 95, elapsed: 1542, ping: 32, averagePing: 35,
  pings: [29, 34, 33, 38, 35, 29, 37, 45, 37, 34, 32, 31, 29, 32, 34, 36, 39, 38, 35, 32],
  memberCount: 3,
  members: [
    { id: '1', name: 'Алекс', self: true, bot: false, speaking: false, mute: false, deaf: false, localMute: false, volume: 100 },
    { id: '2', name: 'Марина', self: false, bot: false, speaking: true, mute: false, deaf: false, localMute: false, volume: 115 },
    { id: '3', name: 'Никита', self: false, bot: false, speaking: false, mute: true, deaf: false, localMute: false, volume: 85 },
  ],
};

export function DiscordPartsEditor({ parts = defaultDiscordParts, onChange }: {
  parts?: DiscordPart[]; onChange: (parts?: DiscordPart[]) => void;
}) {
  const available = (Object.keys(partLabels) as DiscordPart[]).filter(section => !parts.includes(section));
  function move(index: number, step: number) {
    const next = [...parts];
    next.splice(index + step, 0, ...next.splice(index, 1));
    onChange(next);
  }
  return <fieldset className="discord-parts">
    <legend>Состав панели</legend>
    {[...parts, ...available].map((part, i) => {
      const shown = i < parts.length;
      const title = partLabels[part];
      return <div key={part} className={shown ? 'is-included' : undefined}>
        <label><input type="checkbox" checked={shown} disabled={shown && parts.length === 1}
          onChange={() => onChange(shown ? parts.filter(item => item !== part) : [...parts, part])} />{title}</label>
        {shown && <span>
          <button type="button" className="icon-button" disabled={!i} aria-label={title + ' выше'}
            onClick={() => move(i, -1)}><Icon name="arrowUp" size={14} /></button>
          <button type="button" className="icon-button" disabled={i === parts.length - 1} aria-label={title + ' ниже'}
            onClick={() => move(i, 1)}><Icon name="arrowDown" size={14} /></button>
        </span>}
      </div>;
    })}
    <button type="button" className="text-button" disabled={parts.join() === defaultDiscordParts.join()}
      onClick={() => onChange()}>Вернуть исходный состав</button>
  </fieldset>;
}

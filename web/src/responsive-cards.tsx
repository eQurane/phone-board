import { useRef, useState, type ReactNode, type CSSProperties } from 'react';
import type { Card } from './model';
import type { ScreenSize } from './preview-screen';
import { responsiveGrid } from './responsive-layout';
import './responsive-cards.css';

export function ResponsiveCards({ cards, contents, area, gap, onReorder }: {
  cards: readonly Card[];
  contents: readonly ReactNode[];
  area: ScreenSize;
  gap?: number;
  onReorder?: (id: string, index: number) => void;
}) {
  const drag = useRef<string | undefined>(undefined);
  const [target, setTarget] = useState<number>();
  const { columns, rowHeight, gap: gutter, contentHeight } = responsiveGrid(area, cards.length, gap);
  const canDrag = !!onReorder && cards.length > 1;
  const style = {
    '--canvas-columns': columns, gridAutoRows: rowHeight, gap: gutter, height: contentHeight,
  } as CSSProperties;

  function finishDrag() {
    drag.current = undefined;
    setTarget(undefined);
  }

  return <div className={`dashboard-grid canvas-grid responsive-grid${canDrag ? ' is-reorderable' : ''}`} style={style}>
    {cards.map((card, index) => <div key={card.id} draggable={canDrag}
      className={`dashboard-card-position${target === index ? ' is-drop-target' : ''}`}
      onDragStart={canDrag ? event => {
        drag.current = card.id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', card.id);
      } : undefined}
      onDragOver={canDrag ? event => {
        if (!drag.current) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setTarget(drag.current === card.id ? undefined : index);
      } : undefined}
      onDragEnd={canDrag ? finishDrag : undefined}
      onDrop={canDrag ? event => {
        if (!drag.current) return;
        event.preventDefault();
        onReorder?.(drag.current, index);
        finishDrag();
      } : undefined}>
      {contents[index]}
    </div>)}
  </div>;
}

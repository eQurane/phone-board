import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from './icons';
import { observePageInteraction } from './page-interaction';
import type { DashboardNavigation } from './navigation-settings';
import type { PageTransition } from './swipe-navigation';
import './page-navigation.css';

export type PageDirection = PageTransition['direction'];

type PageNavigationProps = {
  pages: readonly { id: string; name: string }[];
  pageId: string;
  onPageSelect: (id: string, direction?: PageDirection) => void;
  settings: DashboardNavigation;
  surface: RefObject<HTMLDivElement | null>;
  pinned?: boolean;
  onTogglePin?: () => void;
  remainingRotationMs?: () => number | undefined;
};

const autoHideDelayMs = 3000;

export function PageNavigation({
  pages, pageId, onPageSelect, settings, surface, pinned = false, onTogglePin, remainingRotationMs,
}: PageNavigationProps) {
  const autoHide = settings.visibility === 'autoHide';
  const [revealed, setRevealed] = useState(true);
  const strip = useRef<HTMLDivElement>(null);
  const activeIndicator = useRef<HTMLButtonElement>(null);
  const activeIndex = pages.findIndex(page => page.id === pageId);

  useEffect(() => {
    const element = surface.current;
    if (!autoHide || !element) return;
    let timer: ReturnType<typeof setTimeout>;
    function onInteraction(interacting: boolean) {
      setRevealed(true);
      clearTimeout(timer);
      if (!interacting) timer = setTimeout(() => setRevealed(false), autoHideDelayMs);
    }

    onInteraction(false);
    const interaction = observePageInteraction(element, onInteraction);
    return () => {
      interaction.dispose();
      clearTimeout(timer);
    };
  }, [autoHide, surface]);

  useLayoutEffect(() => {
    const scroller = strip.current;
    const indicator = activeIndicator.current;
    if (!scroller || !indicator) return;
    const viewport = scroller.getBoundingClientRect();
    const button = indicator.getBoundingClientRect();
    const overflow = Math.max(0, button.right - viewport.right) + Math.min(0, button.left - viewport.left);
    if (overflow) scroller.scrollLeft += overflow;
  }, [pages, pageId, settings.indicator]);

  function arrow(direction: PageDirection, label: string) {
    const offset = direction === 'next' ? 1 : -1;
    const target = pages[(activeIndex + offset + pages.length) % pages.length];
    return <button type="button" className={`page-navigation-arrow is-${direction}`}
      aria-label={label} title={label} onClick={() => onPageSelect(target.id, direction)}>
      <Icon name="chevron" size={18} />
    </button>;
  }

  return <nav className="page-navigation" aria-label="Страницы"
    data-position={settings.position} data-placement={autoHide ? 'overlay' : settings.placement}
    data-indicator={settings.indicator} data-revealed={!autoHide || revealed}>
    {settings.showArrows && arrow('previous', 'Предыдущая страница')}
    <div className="page-navigation-indicators" ref={strip}>
      {pages.map((page, index) => <button key={page.id} type="button" className="page-indicator"
        ref={page.id === pageId ? activeIndicator : undefined}
        aria-label={page.name} title={page.name} aria-current={pageId === page.id ? 'page' : undefined}
        onClick={() => onPageSelect(page.id)}>
        {settings.indicator === 'dots' ? <span aria-hidden="true" /> : settings.indicator === 'numbers' ? index + 1 : page.name}
      </button>)}
    </div>
    {settings.showArrows && arrow('next', 'Следующая страница')}
    {settings.showCountdown && !pinned && remainingRotationMs &&
      <RotationCountdown key={pageId} remainingMs={remainingRotationMs} />}
    {onTogglePin && <button type="button" className="page-pin" aria-pressed={pinned} onClick={onTogglePin}>
      Закрепить
    </button>}
  </nav>;
}

function RotationCountdown({ remainingMs }: { remainingMs: () => number | undefined }) {
  function remainingSeconds() {
    const ms = remainingMs();
    return ms === undefined ? undefined : Math.ceil(ms / 1000);
  }
  const [seconds, setSeconds] = useState(remainingSeconds);
  useEffect(() => {
    const interval = setInterval(() => setSeconds(remainingSeconds()), 200);
    return () => clearInterval(interval);
  }, [remainingMs]);
  if (seconds === undefined) return null;
  const label = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return <span className="page-countdown" role="timer" aria-label="Время до перехода" title="Время до перехода">{label}</span>;
}

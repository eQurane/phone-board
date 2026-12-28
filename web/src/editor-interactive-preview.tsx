import { useLayoutEffect, useRef, useState } from 'react';
import type { DiscordPanelState } from './discord';
import type { Dashboard, MediaState, MetricDescriptor, Metrics, Monitoring, ViewOrientation } from './model';
import { observePageInteraction } from './page-interaction';
import { createPageRotation } from './page-rotation';
import { PagedDashboard, type PageTransition } from './paged-dashboard';

function previewVisible() {
  return document.visibilityState === 'visible';
}

export function EditorInteractivePreview({ dashboard, initialPageId, view, catalog, monitoring, metrics, media, discord, discordDemo }: {
  dashboard: Dashboard;
  initialPageId: string;
  view: ViewOrientation;
  catalog: MetricDescriptor[];
  monitoring?: Monitoring;
  metrics: Metrics | null;
  media: MediaState | null;
  discord?: DiscordPanelState;
  discordDemo: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{ id: string; direction?: PageTransition['direction'] }>({ id: initialPageId });
  const [rotation] = useState(() => createPageRotation(id => {
    if (previewVisible()) setSelection({ id, direction: 'next' });
  }));

  useLayoutEffect(() => {
    const interaction = observePageInteraction(surface.current!, rotation.setInteracting);
    function resetWhenHidden() {
      if (!previewVisible()) interaction.reset();
    }
    document.addEventListener('visibilitychange', resetWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', resetWhenHidden);
      rotation.update(undefined, undefined, false);
      interaction.dispose();
    };
  }, [rotation]);

  useLayoutEffect(() => {
    function syncRotation() {
      rotation.update(dashboard, selection.id, previewVisible(), view);
    }
    syncRotation();
    document.addEventListener('visibilitychange', syncRotation);
    return () => document.removeEventListener('visibilitychange', syncRotation);
  }, [dashboard, selection.id, view, rotation]);

  function select(id: string) {
    if (selection.id === id) return;
    rotation.update(dashboard, id, previewVisible(), view);
    rotation.manualNavigation();
    setSelection({ id });
  }

  function togglePin() {
    rotation.setPinned(!rotation.isPinned());
    setSelection(current => ({ ...current }));
  }

  const pinned = rotation.isPinned();
  return <div ref={surface} className="interactive-preview-surface">
    <PagedDashboard pages={dashboard.pages} pageId={selection.id} onPageSelect={select}
      pinned={pinned} onTogglePin={togglePin} showPinControl={dashboard.rotation?.enabled || pinned}
      workspace={dashboard.workspace} navigation={dashboard.navigation} transition={dashboard.transition} transitionDirection={selection.direction}
      onTransitionChange={transition => rotation.setTransitioning(transition !== null)}
      remainingRotationMs={dashboard.rotation?.enabled ? rotation.remainingMs : undefined}
      landscape={view === 'landscape'} catalog={catalog} monitoring={monitoring} metrics={metrics} media={media}
      discord={discord} discordDemo={discordDemo} />
  </div>;
}

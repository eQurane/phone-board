import { pageForView, type Dashboard, type Layout, type ViewOrientation } from './model.ts';

const orientations = ['portrait', 'landscape'] as const;

// MainActivity can only report firstPageCards when the WebView lacks a scoped message listener.
export function firstPageOnly(layout: Layout): Layout {
  const first = ({ pages, workspace }: Dashboard): Dashboard => ({ pages: [pages[0]], workspace });
  return { ...layout, dashboards: {
    portrait: first(layout.dashboards.portrait), landscape: first(layout.dashboards.landscape),
  } };
}

export function panelPageSelection(storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => window.localStorage) {
  const pageIds: Partial<Record<ViewOrientation, string>> = {};

  for (const view of orientations) {
    try {
      const local = storage();
      pageIds[view] = local.getItem('phoneboard.current-page.' + view)
        ?? local.getItem('phonebox.current-page.' + view) ?? undefined;
    } catch {
      // The panel can work with in-memory selection if WebView storage is unavailable.
    }
  }

  function remember(view: ViewOrientation, id: string) {
    if (pageIds[view] === id) return;
    pageIds[view] = id;
    try {
      storage().setItem('phoneboard.current-page.' + view, id);
    } catch {
      // Keep the in-memory selection if WebView cannot persist it.
    }
  }

  function reconcile(layout: Layout) {
    for (const view of orientations) remember(view, pageForView(layout, view, pageIds[view]).id);
  }

  return { pageIds: pageIds as Readonly<typeof pageIds>, remember, reconcile };
}

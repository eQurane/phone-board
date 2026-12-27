type SwipePoint = { clientX: number; clientY: number };

export type PageTransition = {
  sourcePageId: string;
  targetPageId: string;
  direction: 'previous' | 'next';
};

export type SwipePreview = PageTransition & { offset: number };

export function createPageSwipe(pages: readonly { id: string }[], sourcePageId: string, start: SwipePoint, width: number) {
  const sourceIndex = pages.findIndex(page => page.id === sourcePageId);
  if (pages.length < 2 || sourceIndex === -1 || width <= 0) return null;

  let axis: 'horizontal' | 'vertical' | undefined;

  function move(point: SwipePoint): SwipePreview | undefined {
    const dx = point.clientX - start.clientX;
    const dy = point.clientY - start.clientY;
    if (!axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 10) {
      axis = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
    }
    if (axis !== 'horizontal') return;

    const step = dx < 0 ? 1 : -1;
    return {
      sourcePageId,
      targetPageId: pages[(sourceIndex + step + pages.length) % pages.length].id,
      direction: step === 1 ? 'next' : 'previous',
      offset: Math.max(-1, Math.min(1, dx / width)),
    };
  }

  function finish(point: SwipePoint): string | undefined {
    const preview = move(point);
    if (preview && Math.abs(point.clientX - start.clientX) >= Math.min(width / 4, 96)) return preview.targetPageId;
  }

  return { move, finish };
}

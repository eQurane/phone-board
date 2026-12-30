import type { Metrics, MetricReading } from './model.ts';

export function testMetrics(input: Record<string, string>, live: Metrics | null): Metrics {
  const values: Record<string, MetricReading> = {};
  for (const [source, raw] of Object.entries(input)) {
    const text = raw.trim();
    const n = Number(text.replace(',', '.'));
    const value = !text ? null : Number.isFinite(n) ? n : text;
    const unit = live?.values?.[source]?.unit || (source.endsWith('.temp') ? '°C'
      : ['cpu','gpu','ram'].includes(source) || source.endsWith('.percent') ? '%' : '');
    values[source] = { value, unit, series: typeof value === 'number' ? [[0, value],[1000, value]] : [] };
  }
  return { cpu:0, ram:0, usedMiB:0, totalMiB:0, values };
}

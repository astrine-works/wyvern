import 'uplot/dist/uPlot.min.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import uPlot from 'uplot';
import type { MetricsRow } from '../../shared/api.ts';

export interface Series {
	label: string;
	at: number; // column in MetricsRow
}
const colors = ['#a78bfa', '#6f6884'];

export function Chart({ title, rows, series, format, max }: { title: string; rows: MetricsRow[]; series: Series[]; format: (n: number) => string; max?: number }) {
	const host = useRef<HTMLDivElement>(null);
	const plot = useRef<uPlot>(null);
	const [hover, setHover] = useState<number | null>(null);
	const data = useMemo(() => [rows.map((r) => r[0] / 1000), ...series.map((s) => rows.map((r) => r[s.at] ?? null))] as uPlot.AlignedData, [rows, series]);
	const latest = useRef(data);
	latest.current = data;

	useEffect(() => {
		const el = host.current!;
		const u = new uPlot(
			{
				width: el.clientWidth,
				height: 132,
				padding: [8, 6, 0, 0],
				cursor: { points: { size: 6 }, y: false, sync: { key: 'server' }, drag: { x: false, y: false } },
				legend: { show: false },
				scales: { y: { range: (_u, _min, top) => [0, max ?? Math.max(top * 1.15, 1)] } },
				axes: [
					{ stroke: '#948da6', font: '11px InterVariable', grid: { show: false }, ticks: { show: false }, size: 24, space: 70, values: '{HH}:{mm}' as unknown as uPlot.Axis.Values },
					{ stroke: '#948da6', font: '11px InterVariable', grid: { stroke: '#231f30', width: 1 }, ticks: { show: false }, size: 58, space: 34, values: (_u, v) => v.map(format) },
				],
				series: [{}, ...series.map((_, i) => ({ stroke: colors[i]!, width: 1.5, spanGaps: false, points: { show: false }, ...(i === 0 ? { fill: 'rgba(167, 139, 250, 0.08)' } : {}) }))],
				hooks: { setCursor: [(p) => setHover(p.cursor.idx ?? null)] },
			},
			latest.current,
			el,
		);
		plot.current = u;
		const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: 132 }));
		ro.observe(el);
		return () => {
			ro.disconnect();
			u.destroy();
		};
	}, [series, max, format]);
	useEffect(() => void plot.current?.setData(data), [data]);

	const shown = rows[hover ?? -1] ?? rows.at(-1);
	return (
		<div className="panel min-w-0 p-3 pb-1.5">
			<div className="mb-1 flex items-baseline gap-4">
				<h3 className="font-medium">{title}</h3>
				{series.map((s, i) => {
					const v = shown?.[s.at];
					return (
						<span key={s.label} className="flex items-center gap-1.5 text-muted">
							{series.length > 1 && (
								<>
									<span className="h-0.5 w-3 rounded" style={{ background: colors[i] }} /> {s.label}
								</>
							)}
							<span className="text-fg">{typeof v === 'number' ? format(v) : ''}</span>
						</span>
					);
				})}
				{hover !== null && shown && <span className="ml-auto text-xs text-muted">{new Date(shown[0]).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>}
			</div>
			<div ref={host} className="w-full" />
		</div>
	);
}

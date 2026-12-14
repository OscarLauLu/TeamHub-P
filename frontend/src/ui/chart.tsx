// Envoltorio de Apache ECharts (tree-shaking) con tema claro/oscuro, animaciones y tabla alternativa accesible.
import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart, HeatmapChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, MarkLineComponent, DatasetComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { Table2 } from 'lucide-react';

echarts.use([BarChart, LineChart, PieChart, HeatmapChart, GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, MarkLineComponent, DatasetComponent, CanvasRenderer]);

const isDark = () => document.documentElement.dataset.theme === 'dark';
export const chartText = () => (isDark() ? '#A0A8B0' : '#667788');
export const chartGrid = () => (isDark() ? '#2F353C' : '#E3E8EE');

type Props = { option: any; height?: number; onClick?: (p: any) => void; ariaLabel: string; table?: { head: string[]; rows: (string | number)[][] } };
export function Chart({ option, height = 260, onClick, ariaLabel, table }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const inst = useRef<echarts.ECharts | null>(null);
  const [showTable, setShowTable] = useState(false);
  useEffect(() => {
    if (!el.current) return;
    inst.current = echarts.init(el.current, undefined, { renderer: 'canvas' });
    const ro = new ResizeObserver(() => inst.current?.resize({ animation: { duration: 200 } }));
    ro.observe(el.current);
    const mo = new MutationObserver(() => inst.current?.setOption(theme(option), { notMerge: false }));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { ro.disconnect(); mo.disconnect(); inst.current?.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!inst.current) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion === 'true';
    inst.current.setOption({ ...theme(option), animation: !reduce, animationDuration: 700, animationEasing: 'cubicOut', animationDurationUpdate: 500 }, { notMerge: true });
    inst.current.off('click');
    if (onClick) inst.current.on('click', onClick);
  }, [option, onClick]);
  return (
    <div style={{ position: 'relative' }}>
      {table && (
        <button type="button" className="icon-btn no-print" style={{ position: 'absolute', right: -4, top: -44, width: 30, height: 30, zIndex: 2 }} title={showTable ? 'Ver gráfico' : 'Ver como tabla'} aria-label={showTable ? 'Ver gráfico' : 'Ver como tabla'} onClick={() => setShowTable((s) => !s)}>
          <Table2 size={15} />
        </button>
      )}
      <div ref={el} role="img" aria-label={ariaLabel} style={{ height, width: '100%', display: showTable ? 'none' : 'block', cursor: onClick ? 'pointer' : 'default' }} />
      {showTable && table && (
        <div className="table-wrap" style={{ maxHeight: height }}>
          <table className="table"><thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={typeof c === 'number' ? 'right num' : ''}>{c}</td>)}</tr>)}</tbody></table>
        </div>
      )}
    </div>
  );
}

function theme(o: any) {
  const t = chartText(); const g = chartGrid();
  const axis = (a: any) => a && (Array.isArray(a) ? a.map(axis1) : axis1(a));
  const axis1 = (a: any) => ({ axisLine: { lineStyle: { color: g } }, axisTick: { show: false }, axisLabel: { color: t, fontSize: 11 }, splitLine: { lineStyle: { color: g, type: 'dashed' } }, ...a });
  return {
    textStyle: { fontFamily: 'Segoe UI, Inter, system-ui, sans-serif' },
    tooltip: { trigger: 'item', backgroundColor: isDark() ? '#20252B' : '#fff', borderColor: g, textStyle: { color: isDark() ? '#E6E9ED' : '#2B3A4A', fontSize: 12 }, extraCssText: 'box-shadow: 0 8px 24px rgba(0,0,0,.15); border-radius: 8px;', ...(o.tooltip || {}) },
    legend: o.legend ? { textStyle: { color: t, fontSize: 12 }, icon: 'roundRect', itemWidth: 10, itemHeight: 10, ...o.legend } : undefined,
    ...o,
    xAxis: axis(o.xAxis), yAxis: axis(o.yAxis),
  };
}

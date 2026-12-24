import type { XAxisTickContentProps } from "recharts";

// End labels face inward. At enlarged text sizes stagger the endpoints
// when both labels cannot fit side by side in the plot.
export function horizontalTicks(fontSize: number) {
  return function HorizontalTick({ x, y, width, index, visibleTicksCount, payload, tickFormatter }: XAxisTickContentProps) {
    const last = visibleTicksCount - 1;
    const label = tickFormatter ? tickFormatter(payload.value, index) : String(payload.value);
    const slots = Math.floor(Number(width) / (fontSize * 4.6));
    const stride = Math.max(1, Math.ceil(last / Math.max(1, slots - 1)));
    const edge = index === 0 || index === last;
    if (!edge && (index % stride || last - index < stride)) return null;
    return <text x={x} y={y} dy={slots < 2 && last > 0 && index === last ? "2.34em" : "0.86em"}
      fontSize={fontSize} fill="var(--color-textSecondary)"
      textAnchor={!last || !edge ? "middle" : index === last ? "end" : "start"}>{label}</text>;
  };
}

// Automatically rounded numeric ticks can cluster just inside either
// endpoint. Keep the existing ±3 °F domain and evenly space its labels.
export function temperatureTicks(points: { x: number }[]) {
  const values = points.map(p => p.x);
  if (!values.length) return [];
  const start = Math.min(...values) - 3;
  const end = Math.max(...values) + 3;
  return [start, (start + end) / 2, end];
}

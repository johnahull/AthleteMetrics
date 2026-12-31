/** One colour and dash pattern per picked athlete, so lines differ without colour */
export const SERIES = [
  { color: '#1d4ed8', dash: [] as number[] },
  { color: '#b45309', dash: [10, 6] },
  { color: '#7e22ce', dash: [3, 4] },
  { color: '#0f766e', dash: [14, 5, 3, 5] },
  { color: '#be123c', dash: [8, 3] },
  { color: '#374151', dash: [2, 2] },
];

export function Swatch({ index }: { index: number }) {
  return <span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: SERIES[index].color }} />;
}

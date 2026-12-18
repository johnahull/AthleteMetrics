import { Star } from 'lucide-react';

/** The star beside an all-time best segment time. amber-700 keeps 3:1 on white and on the fly tint (green-100). */
export function BestMark() {
  return (
    <>
      <Star aria-hidden="true" className="ml-1 inline h-3.5 w-3.5 fill-amber-700 text-amber-700" />
      <span className="sr-only">, best</span>
    </>
  );
}

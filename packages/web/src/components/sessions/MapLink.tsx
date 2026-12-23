/** " · Map" after a place, when the location has a map link (AM-FEAT-038) */
export function MapLink({ area, url }: { area: string; url: string | null }) {
  if (!url) return null;
  return <> · <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Map of ${area}`} className="font-medium underline underline-offset-4">Map</a></>;
}

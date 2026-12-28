/** A session as a calendar entry (AM-FEAT-038): the same text in the calendar file and in the Google Calendar link */

export interface CalendarEntry {
  name: string;
  /** ISO instants */
  startsAt: string;
  endsAt: string;
  timeZone: string;
  location: string;
  description: string;
}

/** Of one session. Never add athlete names, a roster or booking counts: the entry leaves the app. */
export function sessionCalendarEntry(s: {
  name: string; focus: string | null; startsAt: string | Date; endsAt: string | Date; timeZone: string; area: string; address: string | null; mapUrl: string | null;
}): CalendarEntry {
  return {
    name: s.name,
    startsAt: new Date(s.startsAt).toISOString(),
    endsAt: new Date(s.endsAt).toISOString(),
    timeZone: s.timeZone,
    location: s.address ?? s.mapUrl ?? s.area,
    // Without an address the map link is the place already
    description: [s.focus, s.address && s.mapUrl && `Map: ${s.mapUrl}`].filter(Boolean).join("\n"),
  };
}

/** 20270105T230000Z */
export const formatUtcStamp = (at: Date): string => at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

/** Google's page with a new event filled in. A one-time copy: it does not follow later changes of the session. */
export function googleCalendarUrl({ name, startsAt, endsAt, timeZone, location, description }: CalendarEntry): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: name,
    dates: `${formatUtcStamp(new Date(startsAt))}/${formatUtcStamp(new Date(endsAt))}`,
    ctz: timeZone,
    location,
    ...(description && { details: description }),
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

import { CalendarPlus } from "lucide-react";
import { googleCalendarUrl, type CalendarEntry } from "@shared/session-calendar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { buildSessionICS, downloadICS } from "@/utils/event-calendar";

/** The two ways into a calendar, for any dropdown menu (AM-FEAT-038). id: the session. */
export function CalendarMenuItems({ id, entry }: { id: string; entry: CalendarEntry }) {
  return (
    <>
      <DropdownMenuItem asChild className="min-h-11">
        <a href={googleCalendarUrl(entry)} target="_blank" rel="noopener noreferrer">Add to Google Calendar</a>
      </DropdownMenuItem>
      <DropdownMenuItem className="min-h-11" onSelect={() => downloadICS(entry.name, buildSessionICS({ id, ...entry }))}>
        Apple Calendar or Outlook (.ics file)
      </DropdownMenuItem>
    </>
  );
}

/** label: the accessible name, where a page has several of these buttons */
export function AddToCalendar({ id, entry, label }: { id: string; entry: CalendarEntry; label?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-11" aria-label={label}><CalendarPlus className="mr-2 h-4 w-4" aria-hidden="true" />Add to calendar</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <CalendarMenuItems id={id} entry={entry} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * What anyone with the link sees of an organization's schedule, without an account (AM-FEAT-038, P1-P6). Add nothing here
 * that says who or how many are booked, the spots, or the address.
 */

import type { SessionAvailability } from "./family-sessions";
import type { SessionLevel } from "./session-athletes";

export interface PublicScheduleSession {
  id: string;
  name: string;
  focus: string | null;
  /** Who the session is for */
  levels: SessionLevel[];
  sessionDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  area: string;
  availability: Exclude<SessionAvailability, "started" | "cancelled">;
}

export interface PublicScheduleView {
  organization: {
    name: string;
    logoUrl: string | null;
    introSentence: string | null;
    websiteUrl: string | null;
    contactNumber: string | null;
    evaluationUrl: string | null;
    /** Whether the request form has the injury question */
    evaluationAsksInjury: boolean;
    messageNewVisitor: string;
    messageFull: string;
    messageEmpty: string;
  };
  /** In date order */
  sessions: PublicScheduleSession[];
}

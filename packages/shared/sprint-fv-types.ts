/** A date with split measurements an F-V profile can be generated from. */
export interface EligibleSession {
  date: string;
  eventId: string | null;
  eventName: string | null;
  availableSplits: string[];
  hasWeight: boolean;
  profileExists: boolean;
  measurementIds: string[];
  duplicateSplits: number;
}

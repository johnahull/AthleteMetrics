import type { CoachSessionView } from "@shared/training-sessions";

/** A published session as the coach pages get it */
export const coachSession = (over: Partial<CoachSessionView> = {}): CoachSessionView => ({
  id: "s1", organizationId: "o1", name: "Acceleration", focus: null, levels: ["middle_school", "high_school"],
  location: { id: "l1", publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false },
  sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:15", timeZone: "America/Chicago", startsAt: "2027-01-05T23:00:00.000Z", endsAt: "2027-01-06T00:15:00.000Z", spots: 6, bookingMode: "open", hidden: false,
  status: "published", programId: null, repeatId: null, repeatSlot: null, bookedCount: 4, replies: { yes: 0, no: 0, none: 4 }, missingWaivers: 0, waitingRequests: 0, everBooked: true, ended: false,
  updatedAt: "2027-01-01T00:00:00.000Z", ...over,
});

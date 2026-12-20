/**
 * Athlete coaching notes (AM-FEAT-025): the read query shared by the notes route and the MCP get_coaching_notes tool.
 * The caller decides which organizations the viewer may read (writers of the note's own organization).
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { athleteNotes, events, organizations, users } from "@shared/schema";

export async function listAthleteNotes(athleteId: string, organizationIds: string[]) {
  if (organizationIds.length === 0) return [];
  return db.select({
    id: athleteNotes.id,
    athleteId: athleteNotes.athleteId,
    organizationId: athleteNotes.organizationId,
    organizationName: organizations.name,
    authorId: athleteNotes.authorId,
    authorName: users.fullName,
    eventId: athleteNotes.eventId,
    eventName: events.name,
    category: athleteNotes.category,
    flagged: athleteNotes.flagged,
    observedOn: athleteNotes.observedOn,
    body: athleteNotes.body,
    createdAt: athleteNotes.createdAt,
    updatedAt: athleteNotes.updatedAt,
  })
    .from(athleteNotes)
    .innerJoin(organizations, eq(organizations.id, athleteNotes.organizationId))
    .leftJoin(users, eq(users.id, athleteNotes.authorId))
    .leftJoin(events, eq(events.id, athleteNotes.eventId))
    .where(and(eq(athleteNotes.athleteId, athleteId), inArray(athleteNotes.organizationId, organizationIds)))
    .orderBy(desc(athleteNotes.flagged), desc(athleteNotes.observedOn), desc(athleteNotes.createdAt));
}

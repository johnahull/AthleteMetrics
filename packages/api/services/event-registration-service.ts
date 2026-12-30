/**
 * EventRegistrationService - Handles event registration workflows
 * Supports self-registration, approval workflows, waitlists, and check-in
 *
 * TDD Phase 1.4: GREEN - Implementation to make tests pass
 */

import {
  type EventRegistration,
  type InsertEventRegistration,
  type RegistrationStatus,
} from '@shared/schema';
import { events as eventsTable, eventRegistrations, users, userOrganizations, organizations } from '@shared/schema';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { db } from '../db';
import type { IStorage } from '../storage';
import { EventService, type IEventStorage } from './event-service';

/** Thrown by addAthletesDirectly when the request conflicts with the event's state; routes answer 409. */
export class EventRegistrationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventRegistrationConflictError';
  }
}
/** Thrown by addAthletesDirectly when the event does not exist (or vanished mid-request); routes answer 404. */
export class EventNotFoundError extends Error {
  constructor(message = 'Event not found') {
    super(message);
    this.name = 'EventNotFoundError';
  }
}
export class EventCancelledError extends EventRegistrationConflictError {
  constructor(message = 'Event is cancelled and cannot take new athletes') {
    super(message);
    this.name = 'EventCancelledError';
  }
}
export class EventFrozenError extends EventRegistrationConflictError {
  constructor(message = 'Event is frozen and registrations cannot be modified') {
    super(message);
    this.name = 'EventFrozenError';
  }
}
export class RegistrationChangedError extends EventRegistrationConflictError {
  constructor(message = 'Registration changed while adding athletes, please try again') {
    super(message);
    this.name = 'RegistrationChangedError';
  }
}

export interface RegisterOptions {
  discoveryMethod?: 'event_code' | 'direct_link' | 'invitation' | 'org_roster' | null;
  athleteNotes?: string | null;
  /** The event's code: what lets someone outside the organization register for a private event */
  eventCode?: string | null;
}

export interface RegistrationFilters {
  status?: RegistrationStatus;
  limit?: number;
  offset?: number;
}

/**
 * Extended storage interface for registration operations
 */
export interface IRegistrationStorage extends IStorage {
  createEventRegistration(data: InsertEventRegistration): Promise<EventRegistration>;
  getEventRegistration(eventId: string, userId: string): Promise<EventRegistration | null>;
  getEventRegistrationById(id: string): Promise<EventRegistration | null>;
  updateEventRegistration(id: string, data: Partial<InsertEventRegistration>): Promise<EventRegistration>;
  deleteEventRegistration(id: string): Promise<void>;
  listEventRegistrations(eventId: string, filters?: RegistrationFilters): Promise<EventRegistration[]>;
  countEventRegistrations(eventId: string, excludeStatuses?: RegistrationStatus[]): Promise<number>;
  getNextRegistrationNumber(eventId: string): Promise<number>;
  getNextWaitlistPosition(eventId: string): Promise<number>;
  getFirstWaitlistedRegistration(eventId: string): Promise<EventRegistration | null>;
}

export interface DirectAddOptions {
  /** true (default): registrations end up checked_in; false: approved */
  checkIn?: boolean;
}

export interface DirectAddResult {
  added: string[];
  updated: string[];
  alreadyOnEvent: string[];
  rejected: Array<{ userId: string; reason: 'not_in_organization' }>;
  overCapacity?: boolean;
}

export class EventRegistrationService {
  private storage: IRegistrationStorage;

  constructor(storage: IRegistrationStorage) {
    this.storage = storage;
  }

  /**
   * Register a user for an event
   * Handles different registration modes (open, request_approval, invitation_only)
   * and capacity/waitlist management
   */
  async registerForEvent(
    eventId: string,
    userId: string,
    options: RegisterOptions = {}
  ): Promise<EventRegistration> {
    // Get the event to check registration rules
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new Error('Event not found');
    }

    // Outsiders: never a draft, and a private event only with its code
    const isPrivate = event.visibility !== 'public';
    if ((event.status === 'draft' || isPrivate)
      && !(await new EventService(this.storage as IEventStorage).isInsider(event, userId))) {
      if (event.status === 'draft') {
        throw new Error('Event not found');
      }
      if (!event.eventCode || options.eventCode?.toUpperCase() !== event.eventCode.toUpperCase()) {
        throw new Error('Access denied: this event needs its event code');
      }
    }

    // Check if event is frozen
    if (event.isFrozen) {
      throw new Error('Event is frozen and not accepting registrations');
    }

    // Check registration mode - invitation_only requires explicit invitation
    if (event.registrationMode === 'invitation_only' && options.discoveryMethod !== 'invitation') {
      throw new Error('This event is invite-only. Self-registration is not allowed.');
    }

    // Check for duplicate registration
    const existingReg = await this.storage.getEventRegistration(eventId, userId);
    if (existingReg) {
      throw new Error('You are already registered for this event');
    }

    // Get user info for snapshot
    const user = await this.storage.getUser(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Get user's organization for snapshot (if any)
    const userOrgs = await this.storage.getUserOrganizations(userId);
    const primaryOrg = userOrgs.length > 0 ? userOrgs[0] : null;

    // Determine initial status based on registration mode
    let status: RegistrationStatus = 'approved';
    let waitlistPosition: number | null = null;

    if (event.registrationMode === 'request_approval') {
      status = 'pending';
    } else if (event.registrationMode === 'open') {
      // Check capacity for open events
      if (event.maxRegistrations !== null) {
        const currentCount = await this.storage.countEventRegistrations(
          eventId,
          ['cancelled', 'declined']
        );

        if (currentCount >= event.maxRegistrations) {
          // Add to waitlist
          status = 'waitlisted';
          waitlistPosition = await this.storage.getNextWaitlistPosition(eventId);
        }
      }
    }

    // Get next registration number
    const registrationNumber = await this.storage.getNextRegistrationNumber(eventId);

    // Create the registration
    const registrationData: InsertEventRegistration = {
      eventId,
      userId,
      userFullNameSnapshot: user.fullName || `${user.firstName} ${user.lastName}`,
      organizationIdSnapshot: primaryOrg?.organization?.id || null,
      organizationNameSnapshot: primaryOrg?.organization?.name || null,
      status,
      registrationNumber,
      discoveryMethod: options.discoveryMethod || null,
      waitlistPosition,
      athleteNotes: options.athleteNotes || null,
    };

    const registration = await this.storage.createEventRegistration(registrationData);

    // Create audit log
    await this.storage.createAuditLog({
      userId,
      action: 'event_registration_created',
      resourceType: 'event',
      resourceId: eventId,
      details: JSON.stringify({
        eventName: event.name,
        registrationId: registration.id,
        status: registration.status,
        discoveryMethod: options.discoveryMethod,
      }),
    });

    return registration;
  }

  /**
   * Get a user's own registration for an event
   */
  async getMyRegistration(eventId: string, userId: string): Promise<EventRegistration | null> {
    return this.storage.getEventRegistration(eventId, userId);
  }

  /**
   * Cancel a registration
   * Promotes first waitlisted person if capacity opens up
   */
  async cancelRegistration(
    eventId: string,
    userId: string,
    cancelledBy: string
  ): Promise<EventRegistration> {
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new Error('Event not found');
    }

    if (event.isFrozen) {
      throw new Error('Event is frozen and registrations cannot be modified');
    }

    const registration = await this.storage.getEventRegistration(eventId, userId);
    if (!registration) {
      throw new Error('Registration not found');
    }

    // Check authorization - user can cancel their own, admins can cancel any
    if (registration.userId !== cancelledBy) {
      if (!event.organizationId) {
        throw new Error('Not authorized to cancel this registration');
      }
      const roles = await this.storage.getUserRoles(cancelledBy, event.organizationId);
      const isAdmin = roles.includes('org_admin') || roles.includes('coach');
      if (!isAdmin) {
        throw new Error('Not authorized to cancel this registration');
      }
    }

    const wasApproved = registration.status === 'approved';

    // Update registration to cancelled
    const cancelledReg = await this.storage.updateEventRegistration(registration.id, {
      status: 'cancelled',
    });

    // Create audit log
    await this.storage.createAuditLog({
      userId: cancelledBy,
      action: 'event_registration_cancelled',
      resourceType: 'event',
      resourceId: eventId,
      details: JSON.stringify({
        eventName: event.name,
        registrationId: registration.id,
        cancelledUserId: userId,
        previousStatus: registration.status,
      }),
    });

    // Promote from waitlist if a spot opened up
    if (wasApproved && event.maxRegistrations !== null) {
      await this.promoteFromWaitlist(eventId, event.name);
    }

    return cancelledReg;
  }

  /**
   * List all registrations for an event (admin view)
   */
  async listRegistrations(
    eventId: string,
    requestingUserId: string,
    filters?: RegistrationFilters
  ): Promise<EventRegistration[]> {
    // We could add permission checks here
    return this.storage.listEventRegistrations(eventId, filters);
  }

  /**
   * Approve a pending registration
   */
  async approveRegistration(
    eventId: string,
    userId: string,
    approvedBy: string
  ): Promise<EventRegistration> {
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new Error('Event not found');
    }

    const registration = await this.storage.getEventRegistration(eventId, userId);
    if (!registration) {
      throw new Error('Registration not found');
    }

    if (registration.status !== 'pending') {
      throw new Error('Registration is not pending - already approved or declined');
    }

    const approved = await this.storage.updateEventRegistration(registration.id, {
      status: 'approved',
      approvedAt: new Date(),
      approvedBy,
    });

    // Create audit log
    await this.storage.createAuditLog({
      userId: approvedBy,
      action: 'event_registration_approved',
      resourceType: 'event',
      resourceId: eventId,
      details: JSON.stringify({
        eventName: event.name,
        registrationId: registration.id,
        approvedUserId: userId,
      }),
    });

    return approved;
  }

  /**
   * Decline a pending registration
   */
  async declineRegistration(
    eventId: string,
    userId: string,
    declinedBy: string,
    reason?: string
  ): Promise<EventRegistration> {
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new Error('Event not found');
    }

    const registration = await this.storage.getEventRegistration(eventId, userId);
    if (!registration) {
      throw new Error('Registration not found');
    }

    if (registration.status !== 'pending') {
      throw new Error('Registration is not pending');
    }

    const declined = await this.storage.updateEventRegistration(registration.id, {
      status: 'declined',
      declinedAt: new Date(),
      declinedBy,
      declineReason: reason || null,
    });

    // Create audit log
    await this.storage.createAuditLog({
      userId: declinedBy,
      action: 'event_registration_declined',
      resourceType: 'event',
      resourceId: eventId,
      details: JSON.stringify({
        eventName: event.name,
        registrationId: registration.id,
        declinedUserId: userId,
        reason,
      }),
    });

    return declined;
  }

  /**
   * Check in an approved registration at the event
   */
  async checkIn(
    eventId: string,
    userId: string,
    checkedInBy: string
  ): Promise<EventRegistration> {
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new Error('Event not found');
    }

    const registration = await this.storage.getEventRegistration(eventId, userId);
    if (!registration) {
      throw new Error('Registration not found');
    }

    // Check for already checked in first (before status check)
    if (registration.status === 'checked_in' || registration.checkedInAt) {
      throw new Error('Athlete is already checked in');
    }

    if (registration.status !== 'approved') {
      throw new Error('Registration must be approved before check-in');
    }

    const checkedIn = await this.storage.updateEventRegistration(registration.id, {
      status: 'checked_in',
      checkedInAt: new Date(),
      checkedInBy,
    });

    // Create audit log
    await this.storage.createAuditLog({
      userId: checkedInBy,
      action: 'event_registration_checked_in',
      resourceType: 'event',
      resourceId: eventId,
      details: JSON.stringify({
        eventName: event.name,
        registrationId: registration.id,
        checkedInUserId: userId,
      }),
    });

    return checkedIn;
  }

  /**
   * Promote the first person from the waitlist when a spot opens
   */
  private async promoteFromWaitlist(eventId: string, eventName: string): Promise<void> {
    const firstWaitlisted = await this.storage.getFirstWaitlistedRegistration(eventId);

    if (firstWaitlisted) {
      await this.storage.updateEventRegistration(firstWaitlisted.id, {
        status: 'approved',
        waitlistPosition: null,
        approvedAt: new Date(),
      });

      // Create audit log
      await this.storage.createAuditLog({
        userId: firstWaitlisted.userId,
        action: 'event_registration_promoted',
        resourceType: 'event',
        resourceId: eventId,
        details: JSON.stringify({
          eventName,
          registrationId: firstWaitlisted.id,
          promotedFromWaitlistPosition: firstWaitlisted.waitlistPosition,
        }),
      });
    }
  }

  /**
   * Add organization athletes straight onto an event roster (coach override).
   * Silent (no email/push), ignores capacity and waitlist, and runs in one transaction.
   * The caller must already have verified that `addedBy` may manage the event's registrations.
   */
  async addAthletesDirectly(
    eventId: string,
    userIds: string[],
    addedBy: { id: string; name: string },
    options: DirectAddOptions = {}
  ): Promise<DirectAddResult> {
    const event = await this.storage.getEvent(eventId);
    if (!event) {
      throw new EventNotFoundError();
    }
    if (!event.organizationId) {
      throw new Error('Event has no organization');
    }
    const organizationId = event.organizationId;
    const checkIn = options.checkIn ?? true;
    const targetStatus: RegistrationStatus = checkIn ? 'checked_in' : 'approved';
    const requested = Array.from(new Set(userIds));

    let eventName = event.name;
    const result = await db.transaction(async (tx) => {
      // Serialise concurrent direct adds so they do not hand out the same registration numbers (the number has
      // no unique constraint). Self-registration does not take this lock, so a racing registration for the same
      // athlete is caught by the (event_id, user_id) unique constraint instead (see onConflictDoNothing below).
      // Status and frozen flag are read under the lock so a concurrent cancel or freeze cannot slip past the check.
      const [locked] = await tx
        .select({ name: eventsTable.name, status: eventsTable.status, isFrozen: eventsTable.isFrozen, maxRegistrations: eventsTable.maxRegistrations })
        .from(eventsTable)
        .where(eq(eventsTable.id, eventId))
        .for('update');
      if (!locked) {
        throw new EventNotFoundError();
      }
      eventName = locked.name;
      if (locked.status === 'cancelled') {
        throw new EventCancelledError();
      }
      if (locked.isFrozen) {
        throw new EventFrozenError();
      }

      const members = await tx
        .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, fullName: users.fullName })
        .from(users)
        .innerJoin(userOrganizations, eq(userOrganizations.userId, users.id))
        .where(and(
          inArray(users.id, requested),
          eq(userOrganizations.organizationId, organizationId),
          eq(userOrganizations.role, 'athlete'),
          isNull(users.deletedAt),
        ));
      const memberById = new Map(members.map((m) => [m.id, m]));

      const [org] = await tx
        .select({ id: organizations.id, name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId));

      const existing = await tx
        .select()
        .from(eventRegistrations)
        .where(and(eq(eventRegistrations.eventId, eventId), inArray(eventRegistrations.userId, requested)));
      const existingByUser = new Map(existing.map((r) => [r.userId, r]));

      const [{ max }] = await tx
        .select({ max: sql<number>`coalesce(max(${eventRegistrations.registrationNumber}), 0)` })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.eventId, eventId));
      let nextNumber = Number(max) + 1;

      const out: DirectAddResult = { added: [], updated: [], alreadyOnEvent: [], rejected: [] };
      const now = new Date();
      const note = `Added directly by ${addedBy.name}`.slice(0, 200);

      for (const userId of requested) {
        const member = memberById.get(userId);
        if (!member) {
          out.rejected.push({ userId, reason: 'not_in_organization' });
          continue;
        }
        let reg = existingByUser.get(userId);
        if (!reg) {
          const [inserted] = await tx
            .insert(eventRegistrations)
            .values({
              eventId,
              userId,
              userFullNameSnapshot: member.fullName || `${member.firstName} ${member.lastName}`,
              organizationIdSnapshot: org?.id ?? organizationId,
              organizationNameSnapshot: org?.name ?? null,
              registrationNumber: nextNumber,
              discoveryMethod: 'org_roster',
              status: targetStatus,
              waitlistPosition: null,
              approvedAt: now,
              approvedBy: addedBy.id,
              checkedInAt: checkIn ? now : null,
              checkedInBy: checkIn ? addedBy.id : null,
              adminNotes: note,
            })
            .onConflictDoNothing({ target: [eventRegistrations.eventId, eventRegistrations.userId] })
            .returning({ id: eventRegistrations.id });
          if (inserted) {
            nextNumber++;
            out.added.push(userId);
            continue;
          }
          // The athlete registered themselves after we read the roster: treat that row as an existing one
          [reg] = await tx
            .select()
            .from(eventRegistrations)
            .where(and(eq(eventRegistrations.eventId, eventId), eq(eventRegistrations.userId, userId)));
          if (!reg) {
            throw new RegistrationChangedError();
          }
        }
        if (reg.status === 'checked_in' || reg.status === 'completed' || reg.status === targetStatus) {
          out.alreadyOnEvent.push(userId);
          continue;
        }
        // Keep the original approval and any admin notes; only the status-related fields change
        const wasApproved = reg.status === 'approved';
        await tx
          .update(eventRegistrations)
          .set({
            status: targetStatus,
            waitlistPosition: null,
            approvedAt: wasApproved && reg.approvedAt ? reg.approvedAt : now,
            approvedBy: wasApproved && reg.approvedBy ? reg.approvedBy : addedBy.id,
            checkedInAt: checkIn ? now : null,
            checkedInBy: checkIn ? addedBy.id : null,
            declinedAt: null,
            declinedBy: null,
            declineReason: null,
            adminNotes: reg.adminNotes || note,
            updatedAt: now,
          })
          .where(eq(eventRegistrations.id, reg.id));
        out.updated.push(userId);
      }

      if (locked.maxRegistrations !== null && (out.added.length > 0 || out.updated.length > 0)) {
        const [{ count }] = await tx
          .select({ count: sql<number>`count(*)` })
          .from(eventRegistrations)
          .where(and(eq(eventRegistrations.eventId, eventId), notInArray(eventRegistrations.status, ['cancelled', 'declined', 'waitlisted'])));
        if (Number(count) > locked.maxRegistrations) {
          out.overCapacity = true;
        }
      }
      return out;
    });

    if (result.added.length > 0 || result.updated.length > 0) {
      // The roster change is already committed; a failed audit write must not turn it into an error response.
      // 'event_registration_created' is the audit action the audit_logs CHECK constraint allows for registrations.
      try {
        await this.storage.createAuditLog({
          userId: addedBy.id,
          action: 'event_registration_created',
          resourceType: 'event',
          resourceId: eventId,
          details: JSON.stringify({
            eventName,
            discoveryMethod: 'org_roster',
            directAdd: true,
            status: targetStatus,
            added: result.added,
            updated: result.updated,
            alreadyOnEvent: result.alreadyOnEvent.length,
            rejected: result.rejected.length,
            overCapacity: result.overCapacity ?? false,
          }),
        });
      } catch (error) {
        console.error('Failed to write audit log for direct athlete add:', error);
      }
    }

    return result;
  }
}

import { connect } from './organization';
import { createWorld, type World } from './world';

/** Events rows go straight to the database: the event routes allow few requests per IP for the whole suite. */

export async function createEventsWorld(label: string): Promise<World> {
  const world = await createWorld(label, { measurements: false });
  const sql = connect();
  try {
    await sql`UPDATE organizations SET events_enabled = true WHERE id = ${world.org.id}`;
  } finally {
    await sql.end();
  }
  return world;
}

export async function insertEvent(
  world: World,
  options: { name: string; days?: number; status?: string; mode?: string; max?: number; location?: string },
) {
  const { name, days = 30, status = 'published', mode = 'open', max = null, location = null } = options;
  const code = Math.random().toString(36).slice(2, 10).toUpperCase();
  const sql = connect();
  try {
    // Event dates are calendar dates stored as UTC midnight
    const [event] = await sql<Array<{ id: string }>>`
      INSERT INTO events (organization_id, name, start_date, status, visibility, registration_mode, max_registrations, event_code, location, created_by)
      VALUES (${world.org.id}, ${`${name} ${world.tag}`}, date_trunc('day', now()) + ${days} * interval '1 day', ${status}, 'public',
              ${mode}, ${max}, ${code}, ${location}, ${world.users.coach.id})
      RETURNING id`;
    return { id: event.id, name: `${name} ${world.tag}`, code };
  } finally {
    await sql.end();
  }
}

export async function insertRegistration(eventId: string, user: { id: string; name: string }, status = 'approved') {
  const sql = connect();
  try {
    await sql`
      INSERT INTO event_registrations (event_id, user_id, user_full_name_snapshot, status)
      VALUES (${eventId}, ${user.id}, ${user.name}, ${status})`;
  } finally {
    await sql.end();
  }
}

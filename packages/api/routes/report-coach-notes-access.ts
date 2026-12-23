/**
 * coachNotes is coach-authored context about a child: only writers (coach / org_admin / site admin) of the
 * report row's own organization may read it. The same goes for the raw resultNotes (hidden and stale text, editor ids);
 * readers get the resolved notes in the report data. Every route that returns a reports row goes through here.
 */
import { getOrgRole, writerOrgIds } from "../permissions/measurement-helpers";

export { writerOrgIds }; // moved to the permissions module; re-exported for existing importers

type Viewer = Parameters<typeof getOrgRole>[0];

export function omitCoachNotes<T extends { coachNotes?: unknown; resultNotes?: unknown }>(report: T): Omit<T, 'coachNotes' | 'resultNotes'> {
  const { coachNotes: _coachNotes, resultNotes: _resultNotes, ...rest } = report;
  return rest;
}

/** Strip coachNotes and resultNotes from every row whose organization the viewer does not write in. */
export async function stripCoachNotesForViewer<T extends { organizationId: string; coachNotes?: unknown; resultNotes?: unknown }>(
  user: Viewer,
  rows: T[],
): Promise<Array<T | Omit<T, 'coachNotes' | 'resultNotes'>>> {
  const writers = await writerOrgIds(user, rows.map((r) => r.organizationId));
  return rows.map((r) => (writers.has(r.organizationId) ? r : omitCoachNotes(r)));
}

export async function forViewer<T extends { organizationId: string; coachNotes?: unknown; resultNotes?: unknown }>(user: Viewer, report: T) {
  return (await stripCoachNotesForViewer(user, [report]))[0];
}

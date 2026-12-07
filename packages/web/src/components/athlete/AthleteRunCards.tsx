import { FlyingRunsCard } from './FlyingRunsCard';
import { SprintRunsCard } from './SprintRunsCard';
import { useRunReviews } from './useRunReviews';
import type { SprintRunMeasurement } from '@/utils/sprint-runs';
import type { FlyRunSourceRow } from '@/utils/fly-run-rows';

/**
 * The Sprint runs and Flying runs cards of one athlete's profile or dashboard, with their form review links (AM-FEAT-035).
 * `canAdd` is the coach view; the server still decides where a review can be added.
 */
export function AthleteRunCards({ athleteId, athleteName, measurements, canAdd }: {
  athleteId: string | undefined;
  athleteName: string;
  measurements: Array<SprintRunMeasurement & FlyRunSourceRow>;
  canAdd: boolean;
}) {
  const { runReviews, dialog } = useRunReviews(athleteId, athleteName, canAdd);
  return (
    <>
      <SprintRunsCard measurements={measurements} className="mb-8" runReviews={runReviews} />
      <FlyingRunsCard measurements={measurements} className="mb-8" runReviews={runReviews} />
      {dialog}
    </>
  );
}

/** Benchmark achievement counts, shared by the team report screens and the team PDF. */

export interface RankedAthlete {
  userId: string;
  benchmarkComparisons?: Record<string, Array<{ benchmarkName: string; meetsOrExceeds: boolean }>>;
}

/**
 * Achievement statistics for a benchmark tier.
 */
export interface BenchmarkAchievement {
  /** The benchmark tier name */
  tier: string;
  /** Number of athletes meeting this benchmark */
  count: number;
  /** Percentage of athletes meeting this benchmark */
  percentage: number;
}

/**
 * Calculates benchmark achievement statistics from athlete rankings.
 *
 * This function:
 * 1. Collects all unique benchmark names across all athletes/metrics
 * 2. Counts how many athletes meet each benchmark
 * 3. Adds "No benchmark met" for athletes who meet no benchmarks
 * 4. Filters out benchmarks with zero count
 * 5. Sorts by count descending
 *
 * @param athleteRankings - Array of athlete ranking data with benchmark comparisons
 * @returns Array of benchmark achievements sorted by count
 */
export function calculateBenchmarkAchievements(
  athleteRankings: RankedAthlete[]
): BenchmarkAchievement[] {
  if (!athleteRankings || athleteRankings.length === 0) {
    return [];
  }

  // Get all unique benchmark names across all metrics
  const allBenchmarkNames = new Set<string>();
  athleteRankings.forEach((athlete) => {
    if (athlete.benchmarkComparisons) {
      Object.values(athlete.benchmarkComparisons).forEach((comparisons) => {
        comparisons.forEach((comp) => allBenchmarkNames.add(comp.benchmarkName));
      });
    }
  });

  // If no benchmarks configured, return empty
  if (allBenchmarkNames.size === 0) {
    return [];
  }

  // Count how many athletes meet each benchmark
  // A set per benchmark so an athlete meeting it on several metrics counts once
  const benchmarkAthletes: Record<string, Set<string>> = {};
  Array.from(allBenchmarkNames).forEach((benchmarkName) => {
    benchmarkAthletes[benchmarkName] = new Set();
  });

  // Track which athletes meet at least one benchmark
  const athletesWithBenchmarks = new Set<string>();

  athleteRankings.forEach((athlete) => {
    if (athlete.benchmarkComparisons) {
      // Check all metrics and all benchmarks
      Object.values(athlete.benchmarkComparisons).forEach((comparisons) => {
        comparisons.forEach((comp) => {
          if (comp.meetsOrExceeds) {
            benchmarkAthletes[comp.benchmarkName].add(athlete.userId);
            athletesWithBenchmarks.add(athlete.userId);
          }
        });
      });
    }
  });

  // Convert to array format for rendering, sorted by count descending
  const achievements = Array.from(allBenchmarkNames)
    .map((benchmarkName) => ({
      tier: benchmarkName,
      count: benchmarkAthletes[benchmarkName].size,
      percentage: (benchmarkAthletes[benchmarkName].size / athleteRankings.length) * 100,
    }))
    .filter((achievement) => achievement.count > 0) // Only show benchmarks that are met
    .sort((a, b) => b.count - a.count); // Sort by count descending

  // Count athletes who didn't meet any benchmark
  const noTierCount = athleteRankings.length - athletesWithBenchmarks.size;

  // Add "no benchmark met" if applicable
  if (noTierCount > 0) {
    achievements.push({
      tier: 'No benchmark met',
      count: noTierCount,
      percentage: (noTierCount / athleteRankings.length) * 100,
    });
  }

  return achievements;
}

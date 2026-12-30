/** Response of the global search (command palette) endpoint. */

export interface GlobalSearchResult {
  results: {
    athletes: AthleteSearchResult[];
    teams: TeamSearchResult[];
    measurements: MeasurementSearchResult[];
  };
  total: number;
}

export interface AthleteSearchResult {
  id: string;
  name: string;
  team: string | null;
  birthYear: number | null;
  gender: string | null;
}

export interface TeamSearchResult {
  id: string;
  name: string;
  level: string | null;
  athleteCount: number;
}

export interface MeasurementSearchResult {
  id: string;
  athleteName: string;
  metric: string;
  date: string;
  value: number;
}

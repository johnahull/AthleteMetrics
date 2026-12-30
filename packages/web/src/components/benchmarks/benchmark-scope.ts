/** Who owns the benchmarks a component manages: the site (site admins) or one organization. */
export type BenchmarkScope =
  | { scope: "site"; organizationId?: undefined }
  | { scope: "organization"; organizationId: string };

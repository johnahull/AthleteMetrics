import { describe, it, expect } from 'vitest';
import { createReportTemplateSchema, updateReportTemplateSchema } from '../report-template-schemas';

describe('report template description', () => {
  it('update accepts null (clears the description) and a string', () => {
    expect(updateReportTemplateSchema.parse({ description: null }).description).toBeNull();
    expect(updateReportTemplateSchema.parse({ description: ' hi ' }).description).toBe('hi');
    expect('description' in updateReportTemplateSchema.parse({})).toBe(false);
  });

  it('create still rejects null', () => {
    expect(createReportTemplateSchema.safeParse({ name: 'n', metrics: ['A'], description: null }).success).toBe(false);
  });
});

describe('report template charts', () => {
  it('accepts an individual flyRuns choice and templates without it', () => {
    const base = { name: 'n', metrics: ['FLY10_TIME'] };
    expect(createReportTemplateSchema.parse({ ...base, charts: { individual: { flyRuns: true } } }).charts.individual?.flyRuns).toBe(true);
    expect(createReportTemplateSchema.parse({ ...base, charts: { individual: { sprintRuns: true } } }).charts.individual?.flyRuns).toBeUndefined();
  });

  it('accepts run levels for individual charts and rejects bad values or team use', () => {
    const base = { name: 'n', metrics: ['FLY10_TIME'] };
    const individual = { sprintRuns: true, sprintRunsDetail: 'summary', flyRuns: true, flyRunsDetail: 'full' };
    expect(createReportTemplateSchema.parse({ ...base, charts: { individual } }).charts.individual).toEqual(individual);
    expect(updateReportTemplateSchema.parse({ description: null, charts: { individual } }).charts?.individual).toEqual(individual);
    expect(createReportTemplateSchema.safeParse({ ...base, charts: { individual: { sprintRunsDetail: 'off' } } }).success).toBe(false);
    expect(createReportTemplateSchema.safeParse({ ...base, charts: { team: { sprintRunsDetail: 'summary' } } }).success).toBe(false);
  });
});

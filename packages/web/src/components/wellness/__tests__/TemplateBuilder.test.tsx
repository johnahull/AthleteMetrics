import { describe, it, expect } from 'vitest';
import { createWellnessTemplateSchema } from '@shared/wellness-validation';
import { normalizeStatusConfig } from '../TemplateBuilder';

const form = (statusConfig: object) => ({
  name: 'Daily',
  config: { questions: [{ id: 'q1', type: 'scale' as const, label: 'Energy', scaleMin: 1, scaleMax: 5, required: true }], statusConfig },
});
const parse = (statusConfig: object) => createWellnessTemplateSchema.safeParse(normalizeStatusConfig(form(statusConfig)));

// What the untouched form fields register
const UNTOUCHED = { scaleOrientation: undefined, calculationMethod: undefined, redThreshold: undefined, yellowThreshold: undefined, injuryQuestionIds: undefined, injuryOverride: undefined };

describe('normalizeStatusConfig', () => {
  it('lets a template save when the optional status section is untouched', () => {
    const result = parse(UNTOUCHED);
    expect(result.success).toBe(true);
    expect(result.data?.config.statusConfig).toBeUndefined();
  });

  it('keeps thresholds, with the orientation the form shows selected', () => {
    const result = parse({ ...UNTOUCHED, redThreshold: 2, yellowThreshold: 4 });
    expect(result.data?.config.statusConfig).toMatchObject({ scaleOrientation: 'higher_is_better', redThreshold: 2, yellowThreshold: 4 });
  });

  it('still refuses a half-filled status section', () => {
    expect(parse({ ...UNTOUCHED, redThreshold: 2 }).success).toBe(false);
  });
});

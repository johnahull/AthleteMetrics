/**
 * Tests for TOP_SPEED metric validation warnings
 */

import { describe, it, expect } from 'vitest';
import { MeasurementValidator } from '../measurement-validator';
import { OCRConfig } from '@shared/ocr-types';

const mockConfig: OCRConfig = {
  validation: {
    nameMinLength: 2,
    measurementRanges: {
      'TOP_SPEED': { min: 10, max: 25 }
    }
  },
  patterns: {
    measurements: [],
    names: []
  },
  preprocessing: {
    denoise: false,
    contrastEnhancement: false,
    deskew: false
  }
};

describe('TOP_SPEED validation warnings', () => {
  const validator = new MeasurementValidator(mockConfig);

  it('should not warn for normal top speed (12-22 mph)', () => {
    const result = validator.validateMeasurement({
      firstName: 'Mike',
      lastName: 'Johnson',
      metric: 'TOP_SPEED',
      value: '18.5',
      confidence: 85
    });

    expect(result.isValid).toBe(true);
    const speedWarnings = result.warnings.filter(w =>
      w.includes('top speed') || w.includes('Top speed')
    );
    expect(speedWarnings).toHaveLength(0);
  });

  it('should error for values below range (< 10 mph)', () => {
    const result = validator.validateMeasurement({
      firstName: 'Sarah',
      lastName: 'Williams',
      metric: 'TOP_SPEED',
      value: '9.5',
      confidence: 85
    });

    expect(result.isValid).toBe(false);
    expect(result.errors).toContain('Value too low for TOP_SPEED: 9.5 (minimum: 10)');
  });

  it('should error for values above range (> 25 mph)', () => {
    const result = validator.validateMeasurement({
      firstName: 'Chris',
      lastName: 'Brown',
      metric: 'TOP_SPEED',
      value: '26.0',
      confidence: 85
    });

    expect(result.isValid).toBe(false);
    expect(result.errors).toContain('Value too high for TOP_SPEED: 26 (maximum: 25)');
  });

});

describe('Validation consistency across metrics', () => {
  const validator = new MeasurementValidator(mockConfig);

  it('should have similar warning patterns for all time-based metrics', () => {
    const timeMetrics = [
      { metric: 'FLY10_TIME', lowValue: '0.7', highValue: '3.1' },
      { metric: 'DASH_40YD', lowValue: '3.9', highValue: '10.5' },
      { metric: 'AGILITY_505_UNRESOLVED', lowValue: '1.2', highValue: '5.1' },
      { metric: 'T_TEST', lowValue: '7.9', highValue: '14.1' }
    ];

    timeMetrics.forEach(({ metric, lowValue, highValue }) => {
      const lowResult = validator.validateMeasurement({
        firstName: 'Test',
        lastName: 'User',
        metric,
        value: lowValue,
        confidence: 85
      });

      const highResult = validator.validateMeasurement({
        firstName: 'Test',
        lastName: 'User',
        metric,
        value: highValue,
        confidence: 85
      });

      // All metrics should have warnings for extreme values
      expect(lowResult.warnings.length).toBeGreaterThan(0);
      expect(highResult.warnings.length).toBeGreaterThan(0);
    });
  });
});

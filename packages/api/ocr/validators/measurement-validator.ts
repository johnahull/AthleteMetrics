import { ExtractedMeasurementData, OCRConfig } from '@shared/ocr-types';
import { checkOutlier } from '@shared/outlier-ranges';

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  normalizedValue?: number;
}

// The protocol-neutral 5-0-5 token must not appear in user-visible text.
const displayMetric = (metric: string) =>
  metric === 'AGILITY_505_UNRESOLVED' ? '5-0-5' : metric === 'FLY10_TIME_UNRESOLVED' ? '10-yard fly' : metric;

export class MeasurementValidator {
  constructor(private config: OCRConfig) {}

  validateMeasurement(data: ExtractedMeasurementData): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    let normalizedValue: number | undefined;

    // Validate required fields
    if (!data.firstName || data.firstName.trim().length < this.config.validation.nameMinLength) {
      errors.push(`First name too short (minimum ${this.config.validation.nameMinLength} characters)`);
    }

    if (!data.lastName || data.lastName.trim().length < this.config.validation.nameMinLength) {
      errors.push(`Last name too short (minimum ${this.config.validation.nameMinLength} characters)`);
    }

    if (!data.metric) {
      errors.push('Missing measurement metric');
    }

    if (!data.value) {
      errors.push('Missing measurement value');
    } else {
      // Validate and normalize the measurement value
      const valueValidation = this.validateValue(data.metric!, data.value);
      if (!valueValidation.isValid) {
        errors.push(...valueValidation.errors);
      }
      warnings.push(...valueValidation.warnings);
      normalizedValue = valueValidation.normalizedValue;
    }

    // Validate confidence level
    if (data.confidence < 30) {
      warnings.push('Very low confidence measurement - verify accuracy');
    } else if (data.confidence < 60) {
      warnings.push('Low confidence measurement - double-check if possible');
    }

    // Validate date if present
    if (data.date) {
      const dateValidation = this.validateDate(data.date);
      if (!dateValidation.isValid) {
        warnings.push(...dateValidation.errors);
      }
    }

    // Validate age if present
    if (data.age) {
      const ageValidation = this.validateAge(data.age);
      if (!ageValidation.isValid) {
        warnings.push(...ageValidation.errors);
      }
    }

    // Validate name format
    const nameValidation = this.validateName(data.firstName!, data.lastName!);
    warnings.push(...nameValidation.warnings);

    return {
      isValid: errors.length === 0,
      errors,
      warnings,
      normalizedValue
    };
  }

  private validateValue(metric: string, value: string): ValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    
    // Parse numeric value
    const numericValue = parseFloat(value);
    if (isNaN(numericValue)) {
      return {
        isValid: false,
        errors: [`Invalid numeric value: "${value}"`],
        warnings: []
      };
    }

    if (numericValue <= 0) {
      return {
        isValid: false,
        errors: [`Value must be positive: ${numericValue}`],
        warnings: []
      };
    }

    // Check against configured ranges
    const range = this.config.validation.measurementRanges[metric];
    if (range) {
      if (numericValue < range.min) {
        errors.push(`Value too low for ${displayMetric(metric)}: ${numericValue} (minimum: ${range.min})`);
      } else if (numericValue > range.max) {
        errors.push(`Value too high for ${displayMetric(metric)}: ${numericValue} (maximum: ${range.max})`);
      }
    }

    const outlier = checkOutlier(metric, numericValue);
    if (outlier) warnings.push(outlier);

    return {
      isValid: errors.length === 0,
      errors,
      warnings,
      normalizedValue: numericValue
    };
  }

  private validateDate(dateStr: string): ValidationResult {
    const errors: string[] = [];
    
    try {
      const date = new Date(dateStr);
      if (isNaN(date.getTime())) {
        errors.push(`Invalid date format: "${dateStr}"`);
      } else {
        // Check if date is in the future
        if (date > new Date()) {
          errors.push(`Date cannot be in the future: ${dateStr}`);
        }
        
        // Check if date is too old (more than 10 years ago)
        const tenYearsAgo = new Date();
        tenYearsAgo.setFullYear(tenYearsAgo.getFullYear() - 10);
        if (date < tenYearsAgo) {
          errors.push(`Date is too old: ${dateStr}`);
        }
      }
    } catch {
      errors.push(`Unable to parse date: "${dateStr}"`);
    }

    return {
      isValid: errors.length === 0,
      errors,
      warnings: []
    };
  }

  private validateAge(ageStr: string): ValidationResult {
    const errors: string[] = [];
    const age = parseInt(ageStr);
    
    if (isNaN(age)) {
      errors.push(`Invalid age: "${ageStr}"`);
    } else if (age < 8 || age > 40) {
      errors.push(`Age out of reasonable range: ${age} (expected 8-40)`);
    }

    return {
      isValid: errors.length === 0,
      errors,
      warnings: []
    };
  }

  private validateName(firstName: string, lastName: string): { warnings: string[] } {
    const warnings: string[] = [];
    
    // Check for common OCR errors in names
    const suspiciousChars = /[0-9!@#$%^&*()_+=\[\]{}|;:,.<>?]/;
    if (suspiciousChars.test(firstName)) {
      warnings.push(`First name contains suspicious characters: "${firstName}"`);
    }
    if (suspiciousChars.test(lastName)) {
      warnings.push(`Last name contains suspicious characters: "${lastName}"`);
    }

    // Check for very short names that might be OCR errors
    if (firstName.length === 1) {
      warnings.push(`Very short first name: "${firstName}" - verify accuracy`);
    }
    if (lastName.length === 1) {
      warnings.push(`Very short last name: "${lastName}" - verify accuracy`);
    }

    // Check for repeated characters (OCR artifacts)
    const repeatedChars = /(.)\1{3,}/;
    if (repeatedChars.test(firstName)) {
      warnings.push(`First name has repeated characters: "${firstName}"`);
    }
    if (repeatedChars.test(lastName)) {
      warnings.push(`Last name has repeated characters: "${lastName}"`);
    }

    return { warnings };
  }

  validateBatch(measurements: ExtractedMeasurementData[]): {
    valid: ExtractedMeasurementData[];
    invalid: Array<{ data: ExtractedMeasurementData; validation: ValidationResult }>;
    summary: {
      total: number;
      valid: number;
      invalid: number;
      warnings: number;
    };
  } {
    const valid: ExtractedMeasurementData[] = [];
    const invalid: Array<{ data: ExtractedMeasurementData; validation: ValidationResult }> = [];
    let totalWarnings = 0;

    for (const measurement of measurements) {
      const validation = this.validateMeasurement(measurement);
      totalWarnings += validation.warnings.length;

      if (validation.isValid) {
        valid.push(measurement);
      } else {
        invalid.push({ data: measurement, validation });
      }
    }

    return {
      valid,
      invalid,
      summary: {
        total: measurements.length,
        valid: valid.length,
        invalid: invalid.length,
        warnings: totalWarnings
      }
    };
  }
}
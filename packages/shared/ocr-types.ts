import { OCR_ACCEPT_RANGES } from './outlier-ranges';
import { z } from "zod";

export interface OCRProcessingResult {
  success: boolean;
  message: string;
  results: {
    totalExtracted: number;
    successful: number;
    failed: number;
    ocrConfidence: number;
    extractedText: string;
    processedData: ProcessedMeasurement[];
    errors: ImportError[];
    warnings: string[];
  };
}

export interface ProcessedMeasurement {
  measurement: {
    id?: string;
    userId: string;
    metric: string;
    value: number;
    date: string;
    age: number;
    units: string;
    notes?: string;
  };
  athlete: string;
  rawText: string;
  confidence: number;
}

export interface ImportError {
  row: number;
  error: string;
  data?: {
    rawText?: string;
    extractedData?: Partial<ExtractedMeasurementData>;
  };
}

export interface ExtractedMeasurementData {
  firstName?: string;
  lastName?: string;
  metric?: string;
  value?: string;
  date?: string;
  age?: string;
  confidence: number;
  rawText: string;
}

export interface OCRResult {
  text: string;
  confidence: number;
  extractedData: ExtractedMeasurementData[];
  warnings: string[];
}

export interface OCRConfig {
  confidenceThreshold: number;
  maxFileSize: number;
  allowedMimeTypes: string[];
  imageProcessing: {
    enabled: boolean;
    greyscale: boolean;
    normalize: boolean;
    sharpen: boolean;
    convertToPng: boolean;
  };
  validation: {
    measurementRanges: Record<string, { min: number; max: number }>;
    nameMinLength: number;
    dateFormats: string[];
  };
}

// Validation schemas
export const extractedMeasurementSchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  metric: z.string().optional(),
  value: z.string().optional(),
  date: z.string().optional(),
  age: z.string().optional(),
  confidence: z.number().min(0).max(100),
  rawText: z.string(),
});

export const ocrConfigSchema = z.object({
  confidenceThreshold: z.number().min(0).max(100).default(50),
  maxFileSize: z.number().positive().default(10 * 1024 * 1024),
  allowedMimeTypes: z.array(z.string()).default([
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'
  ]),
  imageProcessing: z.object({
    enabled: z.boolean().default(true),
    greyscale: z.boolean().default(true),
    normalize: z.boolean().default(true),
    sharpen: z.boolean().default(true),
    convertToPng: z.boolean().default(true),
  }).prefault({}),
  validation: z.object({
    measurementRanges: z.record(z.string(), z.object({
      min: z.number(),
      max: z.number(),
    })).default(OCR_ACCEPT_RANGES),
    nameMinLength: z.number().min(1).default(2),
    dateFormats: z.array(z.string()).default([
      'MM/DD/YYYY', 'MM-DD-YYYY', 'YYYY-MM-DD', 'DD/MM/YYYY'
    ]),
  }).prefault({}),
}).prefault({});

export type OCRConfigInferred = z.infer<typeof ocrConfigSchema>;
export type ExtractedMeasurementDataInferred = z.infer<typeof extractedMeasurementSchema>;

/**
 * POST /api/import/photo answers 422 when a reading needs a choice the request did not carry; `required` lists the
 * missing ones. One text per choice, shared by the server response and the form's inline alerts.
 */
export type OcrRequiredChoice = 'protocol505' | 'flyRunIn';
export const OCR_REQUIRED_CHOICE_MESSAGES: Readonly<Record<OcrRequiredChoice, string>> = {
  protocol505: 'Choose meters or yards for 5-0-5 readings',
  flyRunIn: 'Choose the run-in distance for 10-yard fly readings',
};

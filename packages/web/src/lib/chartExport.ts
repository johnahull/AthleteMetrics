/**
 * Chart Export Utilities
 * Functions for exporting charts as CSV data or PNG images
 */

import { downloadCSV, arrayToCSV } from './csv';
import type {
  ChartDataPoint,
  TrendData,
  MultiMetricData,
  AnalyticsResponse
} from '@shared/analytics-types';
import { devLog } from '@/utils/dev-logger';

export type ExportFormat = 'csv' | 'png' | 'clipboard' | 'share';

/**
 * Optional metric label map for dynamic metric labels
 * Maps metric codes to their display labels (respects custom labels)
 */
export type MetricLabelMap = Record<string, string>;

/**
 * Export analytics data as CSV
 * @param metricLabelMap Optional map of metric codes to custom labels (for org-level label overrides)
 */
export function exportAnalyticsDataAsCSV(
  analyticsData: AnalyticsResponse,
  chartType: string,
  metrics: { primary: string; additional: string[] },
  metricLabelMap?: MetricLabelMap
): void {
  const timestamp = new Date().toISOString().split('T')[0];
  const metricLabels = [metrics.primary, ...metrics.additional]
    .map(m => metricLabelMap?.[m] || m)
    .join('_');

  const filename = `analytics_${chartType}_${metricLabels}_${timestamp}.csv`;

  // Determine which data structure to export based on what's available
  if (analyticsData.data && analyticsData.data.length > 0) {
    // Export chart data points
    const csvData = convertChartDataPointsToCSV(analyticsData.data, metricLabelMap);
    downloadCSV(csvData, filename);
  } else if (analyticsData.trends && analyticsData.trends.length > 0) {
    // Export trend data
    const csvData = convertTrendDataToCSV(analyticsData.trends, metricLabelMap);
    downloadCSV(csvData, filename);
  } else if (analyticsData.multiMetric && analyticsData.multiMetric.length > 0) {
    // Export multi-metric data
    const csvData = convertMultiMetricDataToCSV(analyticsData.multiMetric, metricLabelMap);
    downloadCSV(csvData, filename);
  } else {
    console.warn('No data available to export');
  }
}

/**
 * Convert ChartDataPoint[] to CSV
 * @param metricLabelMap Optional map for custom metric labels
 */
function convertChartDataPointsToCSV(data: ChartDataPoint[], metricLabelMap?: MetricLabelMap): string {
  const rows = data.map(point => ({
    'Athlete ID': point.athleteId,
    'Athlete Name': point.athleteName,
    'Team': point.teamName || '',
    'Metric': metricLabelMap?.[point.metric] || point.metric,
    'Value': point.value,
    'Date': point.date instanceof Date
      ? point.date.toISOString().split('T')[0]
      : new Date(point.date).toISOString().split('T')[0],
    'Grouping': point.grouping || ''
  }));

  return arrayToCSV(rows);
}

/**
 * Convert TrendData[] to CSV
 * @param metricLabelMap Optional map for custom metric labels
 */
function convertTrendDataToCSV(trends: TrendData[], metricLabelMap?: MetricLabelMap): string {
  const rows: any[] = [];

  trends.forEach(trend => {
    trend.data.forEach(point => {
      rows.push({
        'Athlete ID': trend.athleteId,
        'Athlete Name': trend.athleteName,
        'Team': trend.teamName || '',
        'Metric': metricLabelMap?.[trend.metric] || trend.metric,
        'Value': point.value,
        'Date': point.date instanceof Date
          ? point.date.toISOString().split('T')[0]
          : new Date(point.date).toISOString().split('T')[0]
      });
    });
  });

  return arrayToCSV(rows);
}

/**
 * Convert MultiMetricData[] to CSV
 * Note: MultiMetricData structure only includes athleteId, athleteName, and metrics.
 * It does not include team information, unlike ChartDataPoint and TrendData.
 * @param metricLabelMap Optional map for custom metric labels
 */
function convertMultiMetricDataToCSV(multiMetric: MultiMetricData[], metricLabelMap?: MetricLabelMap): string {
  const rows: any[] = [];

  multiMetric.forEach(athlete => {
    const row: any = {
      'Athlete ID': athlete.athleteId,
      'Athlete Name': athlete.athleteName
    };

    // Add each metric as a column using custom labels if provided
    Object.entries(athlete.metrics).forEach(([metric, value]) => {
      const metricLabel = metricLabelMap?.[metric] || metric;
      row[metricLabel] = value;
    });

    rows.push(row);
  });

  return arrayToCSV(rows);
}

/**
 * Export chart as PNG image
 * Uses html2canvas to capture the entire container
 */
export async function exportChartAsPNG(
  containerElement: HTMLElement | null,
  filename: string
): Promise<void> {
  if (!containerElement) {
    console.warn('No container element available for export');
    return;
  }

  let canvas: HTMLCanvasElement | null = null;

  try {
    // Dynamically import html2canvas
    const html2canvas = (await import('html2canvas-pro')).default;

    // Capture the entire container
    canvas = await html2canvas(containerElement, {
      backgroundColor: '#ffffff',
      scale: 2, // Higher quality
      logging: false,
      useCORS: true
    });

    // Convert to blob and download
    canvas.toBlob((blob) => {
      if (!blob) {
        console.error('Failed to create image blob');
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    }, 'image/png');
  } catch (error) {
    console.error('Error exporting chart as PNG:', error);
  } finally {
    // Clean up canvas to free memory
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  }
}

/**
 * Render a DOM element (e.g. a chart card) to a PNG data URL via html2canvas (JPEG on request, for photos).
 * Returns the data URL string (does not trigger a download).
 */
export async function getChartPngDataUrl(containerElement: HTMLElement, type: 'image/png' | 'image/jpeg' = 'image/png'): Promise<string> {
  // Dynamically import html2canvas
  const html2canvas = (await import('html2canvas-pro')).default;

  const canvas = await html2canvas(containerElement, {
    backgroundColor: '#ffffff',
    scale: 2,
    logging: false,
    useCORS: true,
  });

  return type === 'image/jpeg' ? canvas.toDataURL(type, JPEG_QUALITY) : canvas.toDataURL(type);
}

/** A kinogram photo as PNG is megabytes; as JPEG a few hundred kB, so 8 of them stay well inside the PDF body limit */
const JPEG_QUALITY = 0.85;
const isPhotoBlock = (metricCode: string) => metricCode.startsWith('runMedia:image:');

/**
 * Capture every chart currently in the DOM (both trend charts and report charts).
 * Trend charts carry data-chart-metric={metricCode}.
 * Report charts carry data-report-chart={metricCode} with optional data-report-chart-title={title}.
 */
export interface CapturedChart {
  metricCode: string;
  dataUrl: string;
  title?: string;
  /** Metric group of the nearest ancestor with data-metric-group; absent on section-level charts. */
  group?: string;
  groupLabel?: string;
  /** Chart section the wrapper belongs to (data-metric-section), so each section gets its own headings. */
  section?: string;
}

/** Images in a capture block (e.g. a report kinogram) must be loaded, or html2canvas draws an empty box. A failed or slow image does not block the export. */
const IMAGE_WAIT_MS = 10_000;
function imagesLoaded(node: HTMLElement): Promise<unknown> {
  return Promise.all(Array.from(node.querySelectorAll('img')).filter((img) => !img.complete).map((img) => new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(undefined); };
    const timer = setTimeout(done, IMAGE_WAIT_MS);
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  })));
}

export async function captureTrendCharts(): Promise<CapturedChart[]> {
  const all = Array.from(document.querySelectorAll<HTMLElement>('[data-chart-metric], [data-report-chart]'));

  // Keep only leaf-most capture targets: skip any element that CONTAINS another
  // matched element. This lets a section wrapper (e.g. the distribution Card) carry
  // data-report-chart as a grouping/E2E anchor without being captured as a giant
  // duplicate of the per-metric charts nested inside it.
  const nodes = all.filter((node) => !all.some((other) => other !== node && node.contains(other)));

  // Capture charts concurrently for speed, but isolate per-chart failures: a
  // single html2canvas error must not reject the whole capture and silently
  // abort the PDF download. Each failed chart resolves to null and is dropped;
  // array order (and thus the rendered order in the PDF) is preserved.
  const results = await Promise.all(
    nodes.map(async (node) => {
      const metricCode = node.getAttribute('data-chart-metric') || node.getAttribute('data-report-chart') || '';
      if (!metricCode) return null;
      const title = node.getAttribute('data-report-chart-title') || undefined;
      // The group wrapper sits around the chart (and its heading), so the heading is never captured twice
      const groupNode = node.closest('[data-metric-group]');
      const group = groupNode?.getAttribute('data-metric-group') || undefined;
      const groupLabel = groupNode?.getAttribute('data-metric-group-label') || undefined;
      const section = groupNode?.getAttribute('data-metric-section') || undefined;
      try {
        await imagesLoaded(node);
        // A broken image (404 for this viewer, or still not loaded) would print an empty box: leave the block out
        if (Array.from(node.querySelectorAll('img')).some((img) => img.naturalWidth === 0)) {
          devLog.warn(`Skipping ${metricCode}: an image in it did not load`);
          return null;
        }
        const type = isPhotoBlock(metricCode) ? 'image/jpeg' : 'image/png';
        return { metricCode, dataUrl: await getChartPngDataUrl(node, type), title, group, groupLabel, section } as CapturedChart;
      } catch (error) {
        devLog.error(`Failed to capture trend chart for ${metricCode}:`, error);
        return null;
      }
    }),
  );

  return results.filter((r): r is CapturedChart => r !== null);
}

/**
 * Copy chart to clipboard as image
 * Uses html2canvas to capture and Clipboard API to copy
 */
export async function copyChartToClipboard(
  containerElement: HTMLElement | null
): Promise<void> {
  if (!containerElement) {
    console.warn('No container element available for clipboard copy');
    return;
  }

  // Check if Clipboard API is available
  if (!navigator.clipboard || !navigator.clipboard.write) {
    console.error('Clipboard API not available. Requires HTTPS or localhost.');
    return;
  }

  let canvas: HTMLCanvasElement | null = null;

  try {
    // Dynamically import html2canvas
    const html2canvas = (await import('html2canvas-pro')).default;

    // Capture the entire container
    canvas = await html2canvas(containerElement, {
      backgroundColor: '#ffffff',
      scale: 2, // Higher quality
      logging: false,
      useCORS: true
    });

    // Convert canvas to blob
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas!.toBlob(resolve, 'image/png');
    });

    if (!blob) {
      console.error('Failed to create image blob for clipboard');
      return;
    }

    // Copy to clipboard using Clipboard API
    await navigator.clipboard.write([
      new ClipboardItem({
        'image/png': blob
      })
    ]);

    console.log('Chart copied to clipboard successfully');
  } catch (error) {
    console.error('Error copying chart to clipboard:', error);
  } finally {
    // Clean up canvas to free memory
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  }
}

/**
 * Sanitize a filename to prevent path traversal and injection attacks
 * @param filename - The filename to sanitize
 * @returns Sanitized filename safe for file download
 */
function sanitizeFilename(filename: string): string {
  const sanitized = filename
    // Remove path traversal sequences
    .replace(/\.\./g, '')
    // Remove path separators
    .replace(/[/\\]/g, '')
    // Remove null bytes
    .replace(/\0/g, '')
    // Remove control characters (ASCII 0-31)
    .replace(/[\x00-\x1F]/g, '')
    // Replace whitespace with underscores
    .replace(/\s+/g, '_')
    // Remove other potentially dangerous characters
    .replace(/[<>:"|?*]/g, '')
    // Limit to alphanumeric, underscore, hyphen, and dot
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    // Prevent hidden files
    .replace(/^\.+/, '')
    // Collapse multiple underscores
    .replace(/_+/g, '_')
    // Trim underscores from start and end
    .replace(/^_+|_+$/g, '');

  // Enforce 200 char limit (255 is OS limit, leave room for extension)
  const MAX_LENGTH = 200;
  return sanitized.length > MAX_LENGTH
    ? sanitized.substring(0, MAX_LENGTH)
    : sanitized;
}

/**
 * Generate appropriate filename for export
 * @param metricLabelMap Optional map for custom metric labels
 */
export function generateExportFilename(
  chartType: string,
  metrics: { primary: string; additional: string[] },
  format: ExportFormat,
  metricLabelMap?: MetricLabelMap
): string {
  const timestamp = new Date().toISOString().split('T')[0];
  const metricLabels = [metrics.primary, ...metrics.additional]
    .map(m => metricLabelMap?.[m] || m)
    .join('_');

  const chartTypeName = chartType.replace(/_/g, '-');

  const extension = format === 'csv' ? 'csv' : 'png';
  const viewType = 'chart';

  const rawFilename = `analytics_${chartTypeName}_${metricLabels}_${viewType}_${timestamp}.${extension}`;

  return sanitizeFilename(rawFilename);
}

/**
 * Result of share operation indicating which action was taken
 */
export interface ShareResult {
  action: 'shared' | 'clipboard' | 'cancelled';
}

/**
 * Share chart using Web Share API (mobile-first)
 * Falls back to clipboard copy on unsupported browsers
 * Returns the action taken so caller can display appropriate message
 */
export async function shareChart(
  containerElement: HTMLElement | null,
  title: string,
  filename: string
): Promise<ShareResult> {
  if (!containerElement) {
    throw new Error('No container element available for share');
  }

  let canvas: HTMLCanvasElement | null = null;

  try {
    // Dynamically import html2canvas
    const html2canvas = (await import('html2canvas-pro')).default;

    // Capture the entire container
    canvas = await html2canvas(containerElement, {
      backgroundColor: '#ffffff',
      scale: 2, // Higher quality
      logging: false,
      useCORS: true
    });

    // Convert canvas to blob
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas!.toBlob(resolve, 'image/png');
    });

    if (!blob) {
      throw new Error('Failed to create image blob for share');
    }

    // Check Web Share API support with file sharing
    if (navigator.share && typeof navigator.canShare === 'function') {
      const file = new File([blob], filename, { type: 'image/png' });

      // Check if sharing files is supported
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            title: title,
            text: `Performance chart: ${title}`,
            files: [file]
          });
          return { action: 'shared' };
        } catch (shareError) {
          // User cancelled sharing - this is expected behavior, not an error
          if (shareError instanceof Error && shareError.name === 'AbortError') {
            return { action: 'cancelled' };
          }
          // Log actual errors before re-throwing for better debugging
          devLog.error('Error sharing chart:', shareError);
          throw shareError;
        }
      }
    }

    // Fallback to clipboard copy if Web Share API doesn't support files
    if (!navigator.clipboard || !navigator.clipboard.write) {
      throw new Error('Neither Web Share API nor Clipboard API available');
    }
    await navigator.clipboard.write([
      new ClipboardItem({
        'image/png': blob
      })
    ]);

    return { action: 'clipboard' };
  } finally {
    // Clean up canvas to free memory
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  }
}

import React, { useMemo } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
  ChartOptions
} from 'chart.js';
import { Bar } from 'react-chartjs-2';
import type {
  ChartDataPoint,
  ChartConfiguration,
  StatisticalSummary
} from '@shared/analytics-types';
import { isFly10Metric, formatFly10Dual } from '@/utils/fly10-conversion';
import { useMetricConfig } from '@/hooks/use-metric-config';
import { formatMeasurement, formatRecorded } from '@shared/duration-format';

// Register Chart.js components

interface DistributionChartProps {
  data: ChartDataPoint[];
  config: ChartConfiguration;
  statistics?: Record<string, StatisticalSummary>;
  highlightAthlete?: string;
}

export const DistributionChart = React.memo(function DistributionChart({
  data,
  config,
  statistics,
  highlightAthlete
}: DistributionChartProps) {
  const { getMetricConfig } = useMetricConfig();

  // Transform data for histogram visualization
  const distributionData = useMemo(() => {
    if (!data || data.length === 0) return null;

    // Get metrics from actual data (like BoxPlotChart does)
    const availableMetrics = Array.from(new Set(data.map(d => d.metric)));
    const primaryMetric = availableMetrics[0];

    if (!primaryMetric) return null;

    const metricData = data.filter(d => d.metric === primaryMetric);
    // Convert values to numbers to handle string values
    const values = metricData.map(d => typeof d.value === 'string' ? parseFloat(d.value) : d.value).filter(v => !isNaN(v));
    
    if (values.length === 0) return null;

    // Calculate histogram bins
    const binCount = Math.min(Math.ceil(Math.sqrt(values.length)), 20);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const binWidth = (max - min) / binCount;

    const bins = Array.from({ length: binCount }, (_, i) => ({
      min: min + i * binWidth,
      max: min + (i + 1) * binWidth,
      count: 0,
      athletes: [] as string[]
    }));

    // Populate bins
    values.forEach((value, index) => {
      const binIndex = Math.min(Math.floor((value - min) / binWidth), binCount - 1);
      bins[binIndex].count++;
      bins[binIndex].athletes.push(metricData[index].athleteName);
    });

    const config = getMetricConfig(primaryMetric);
    const durationConfig = config?.displayFormat === 'duration' ? config : null;
    // m:ss values carry no unit
    const unit = durationConfig ? '' : config?.unit || '';
    const binValue = (v: number) => (durationConfig ? formatMeasurement(v, durationConfig) : v.toFixed(2));

    // Create chart data
    const labels = bins.map(bin => 
      `${binValue(bin.min)} - ${binValue(bin.max)}`
    );

    const datasets = [{
      label: `${config?.label || primaryMetric} Distribution`,
      data: bins.map(bin => bin.count),
      backgroundColor: 'rgba(59, 130, 246, 0.6)',
      borderColor: 'rgba(59, 130, 246, 1)',
      borderWidth: 1
    }];

    // Highlight athlete's bin if specified
    if (highlightAthlete) {
      const athleteData = metricData.find(d => d.athleteId === highlightAthlete);
      if (athleteData) {
        // Convert value to number to handle string values
        const numericValue = typeof athleteData.value === 'string' ? parseFloat(athleteData.value) : athleteData.value;
        const athleteBinIndex = Math.min(
          Math.floor((numericValue - min) / binWidth),
          binCount - 1
        );
        
        // Create overlay dataset for highlighted bin
        const highlightData = bins.map((_, index) => 
          index === athleteBinIndex ? bins[index].count : 0
        );
        
        datasets.push({
          label: `${athleteData.athleteName}`,
          data: highlightData,
          backgroundColor: 'rgba(16, 185, 129, 0.8)',
          borderColor: 'rgba(16, 185, 129, 1)',
          borderWidth: 2
        });
      }
    }

    // Simple fallback: use server statistics if available, otherwise calculate from data
    let validatedStats = statistics?.[primaryMetric];

    // Use server stats if they exist and have a valid mean
    if (!validatedStats || typeof validatedStats.mean !== 'number' || isNaN(validatedStats.mean)) {

      if (values.length > 0) {
        // Calculate statistics on client side as fallback
        const sortedValues = [...values].sort((a, b) => a - b);
        const count = sortedValues.length;
        const sum = sortedValues.reduce((acc, val) => acc + val, 0);
        const mean = sum / count;
        const min = Math.min(...sortedValues);
        const max = Math.max(...sortedValues);

        // Calculate median and std dev
        const median = count % 2 === 1
          ? sortedValues[Math.floor(count / 2)]
          : (sortedValues[count / 2 - 1] + sortedValues[count / 2]) / 2;

        const variance = sortedValues.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / count;
        const std = Math.sqrt(variance);

        // Calculate percentiles (like the server does)
        const getPercentile = (p: number) => {
          const index = (p / 100) * (count - 1);
          const lower = Math.floor(index);
          const upper = Math.ceil(index);
          if (lower === upper) return sortedValues[lower];
          const weight = index - lower;
          return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
        };

        validatedStats = {
          count,
          mean,
          median,
          min,
          max,
          std,
          variance,
          percentiles: {
            p5: getPercentile(5),
            p10: getPercentile(10),
            p20: getPercentile(20),
            p25: getPercentile(25),
            p30: getPercentile(30),
            p40: getPercentile(40),
            p50: median,
            p60: getPercentile(60),
            p70: getPercentile(70),
            p75: getPercentile(75),
            p80: getPercentile(80),
            p90: getPercentile(90),
            p95: getPercentile(95)
          }
        };
      }
    }

    return {
      labels,
      datasets,
      binData: bins,
      unit,
      durationConfig,
      primaryMetric,
      validatedStats
    };
  }, [data, statistics, highlightAthlete, getMetricConfig]);

  const show = (value: number) =>
    distributionData?.durationConfig ? formatMeasurement(value, distributionData.durationConfig) : `${value.toFixed(2)}${distributionData?.unit}`;
  const showRecorded = (value: number) =>
    distributionData?.durationConfig ? show(value) : `${formatRecorded(value)}${distributionData?.unit}`;

  // Chart options
  const options: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      ...config.plugins,
      title: {
        display: true,
        text: config.title,
        font: {
          size: 16,
          weight: 'bold'
        }
      },
      subtitle: {
        display: !!config.subtitle,
        text: config.subtitle
      },
      tooltip: {
        callbacks: {
          title: (context) => {
            const binIndex = context[0].dataIndex;
            const binData = distributionData?.binData[binIndex];

            if (!binData) return '';

            // Format range with dual display for FLY10_TIME
            if (distributionData?.primaryMetric && isFly10Metric(distributionData.primaryMetric)) {
              const minFormatted = formatFly10Dual(binData.min, 'time-first', true);
              const maxFormatted = formatFly10Dual(binData.max, 'time-first', true);
              return `Range: ${minFormatted} - ${maxFormatted}`;
            }

            return `Range: ${show(binData.min)} - ${show(binData.max)}`;
          },
          label: (context) => {
            return `Athletes: ${context.parsed.y}`;
          },
          afterLabel: (context) => {
            const binIndex = context.dataIndex;
            const binData = distributionData?.binData[binIndex];
            if (binData && binData.athletes.length > 0) {
              return binData.athletes.slice(0, 5).map(name => `• ${name}`);
            }
            return [];
          }
        }
      },
      legend: {
        display: config.showLegend,
        position: 'top' as const
      }
    },
    scales: {
      x: {
        title: {
          display: true,
          text: `${distributionData?.primaryMetric ?
            getMetricConfig(distributionData.primaryMetric)?.label :
            'Value'} (${distributionData?.durationConfig ? 'mm:ss' : distributionData?.unit})`
        },
        ticks: {
          maxRotation: 45
        }
      },
      y: {
        title: {
          display: true,
          text: 'Number of Athletes'
        },
        beginAtZero: true,
        ticks: {
          stepSize: 1
        }
      }
    },
    elements: {
      bar: {
        borderRadius: 2
      }
    }
  };

  if (!distributionData) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        No data available for distribution chart
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      <Bar data={distributionData} options={options} />
      
      {/* Summary statistics */}
      {distributionData.validatedStats && (
        <div className="mt-4 grid grid-cols-4 gap-4 text-sm">
          <div className="text-center">
            <div className="font-medium">Mean</div>
            <div className="text-muted-foreground">
              {distributionData.validatedStats.mean != null ? show(distributionData.validatedStats.mean) : 'N/A'}
            </div>
          </div>
          <div className="text-center">
            <div className="font-medium">Median</div>
            <div className="text-muted-foreground">
              {distributionData.validatedStats.median != null ? show(distributionData.validatedStats.median) : 'N/A'}
            </div>
          </div>
          <div className="text-center">
            <div className="font-medium">Std Dev</div>
            <div className="text-muted-foreground">
              {distributionData.validatedStats.std != null ? show(distributionData.validatedStats.std) : 'N/A'}
            </div>
          </div>
          <div className="text-center">
            <div className="font-medium">Range</div>
            <div className="text-muted-foreground">
              {distributionData.validatedStats.min != null ? showRecorded(distributionData.validatedStats.min) : 'N/A'} - {distributionData.validatedStats.max != null ? showRecorded(distributionData.validatedStats.max) : 'N/A'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default DistributionChart;
/**
 * Seed default metrics for testing environments
 * This script seeds the 8 default metrics that are normally created by migration 0022
 * For CI/test environments that use db:push instead of migrations
 */

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { siteMetrics } from '../packages/shared/schema';

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL environment variable is required');
  process.exit(1);
}

const client = postgres(DATABASE_URL);
const db = drizzle(client);

async function seedMetrics() {
  try {
    console.log('🌱 Seeding default metrics...');

    const metrics = [
      {
        code: 'FLY10_TIME',
        label: '10-Yard Fly, 20 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 10 yards after a 20-yard run-in, measuring maximum velocity. Fly times from other run-in distances are separate metrics and are not comparable.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'FLY10_TIME_RI5',
        label: '10-Yard Fly, 5 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 10 yards after a 5-yard run-in. A shorter run-in means the athlete is still accelerating, so this time is not comparable to fly times from other run-in distances.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'FLY10_TIME_RI10',
        label: '10-Yard Fly, 10 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 10 yards after a 10-yard run-in. A shorter run-in means the athlete is still accelerating, so this time is not comparable to fly times from other run-in distances.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'FLY10_TIME_RI15',
        label: '10-Yard Fly, 15 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 10 yards after a 15-yard run-in. A shorter run-in means the athlete is still accelerating, so this time is not comparable to fly times from other run-in distances.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'FLY10_TIME_RI30',
        label: '10-Yard Fly, 30 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 10 yards after a 30-yard run-in. A shorter run-in means the athlete is still accelerating, so this time is not comparable to fly times from other run-in distances.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'FLY20_TIME',
        label: '20-Yard Fly, 20 yd run-in',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 1,
        description: 'Time to cover 20 yards after a 20-yard run-in. Not comparable to 10-yard fly times or to fly times from other run-in distances.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'blue',
        icon: 'Clock',
      },
      {
        code: 'VERTICAL_JUMP',
        label: 'Vertical Jump',
        category: 'Power',
        unit: 'in',
        metricType: 'higher_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 2,
        description: 'Maximum vertical jump height in inches, measuring explosive leg power.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 1,
        color: 'purple',
        icon: 'ArrowUp',
      },
      {
        code: 'AGILITY_505_M',
        label: '5-0-5 Agility (m)',
        category: 'agility',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 3,
        description: '5-0-5 agility test: sprint 5 meters, turn 180 degrees, sprint 5 meters back.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'green',
        icon: 'Zap',
      },
      {
        code: 'AGILITY_505_YD',
        label: '5-0-5 Agility (yd)',
        category: 'agility',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 3,
        description: '5-0-5 agility test: sprint 5 yards, turn 180 degrees, sprint 5 yards back.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'green',
        icon: 'Zap',
      },
      {
        code: 'AGILITY_5105',
        label: '5-10-5 Agility',
        category: 'agility',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 4,
        description: '5-10-5 agility test (Pro Agility): sprint 5 yards, turn 180, sprint 10 yards, turn 180, sprint 5 yards.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'yellow',
        icon: 'Zap',
      },
      {
        code: 'T_TEST',
        label: 'T-Test Agility',
        category: 'agility',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 5,
        description: 'T-test agility drill: forward sprint, lateral shuffles, and backward sprint in T-pattern.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'red',
        icon: 'Move',
      },
      {
        code: 'DASH_40YD',
        label: '40-Yard Dash',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 6,
        description: 'Time to sprint 40 yards from a stationary start, measuring acceleration and top-end speed.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'indigo',
        icon: 'Timer',
      },
      {
        code: 'DASH_50YD',
        label: '50-Yard Dash',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 6,
        description: 'Time to sprint 50 yards from a stationary start. Usually the 50-yard gate of a 60-yard dash.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'indigo',
        icon: 'Timer',
      },
      {
        code: 'DASH_60YD',
        label: '60-Yard Dash',
        category: 'speed',
        unit: 's',
        metricType: 'lower_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 6,
        description: 'Time to sprint 60 yards from a stationary start: acceleration, top speed and how well it is held.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 3,
        color: 'indigo',
        icon: 'Timer',
      },
      {
        code: 'RSI',
        label: 'Reactive Strength Index',
        category: 'Power',
        unit: 'ratio',
        metricType: 'higher_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 7,
        description: 'Ratio of jump height to ground contact time, measuring elastic leg power and explosiveness.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 2,
        color: 'orange',
        icon: 'TrendingUp',
      },
      {
        code: 'TOP_SPEED',
        label: 'Top Speed',
        category: 'speed',
        unit: 'mph',
        metricType: 'higher_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 8,
        description: 'Maximum running velocity in miles per hour.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 2,
        color: 'teal',
        icon: 'Gauge',
      },
      {
        // Production makes it a derived metric (migration 0195: the fastest of FLY10_TIME and FLY10_TIME_RI30); this seed keeps
        // it a plain metric so a CI or local database derives no top speed. Without this row CI ranks it lower-is-better
        code: 'TOP_SPEED_MPH',
        label: 'Top Speed (MPH)',
        category: 'speed',
        unit: 'mph',
        metricType: 'higher_is_better' as const,
        isSystemDefault: true,
        isActive: true,
        displayOrder: 8,
        description: 'Top running speed in miles per hour: the average speed over the fastest 10-yard fly with a 20 or 30 yard run-in. Being an average over 10 yards, it reads about 1-3% below a GPS or radar peak.',
        sportAssociations: null, // Available to all sports
        decimalPrecision: 2,
        color: 'teal',
        icon: 'Gauge',
      },
    ];

    // Insert metrics with conflict handling (idempotent)
    for (const metric of metrics) {
      await db.insert(siteMetrics)
        .values(metric)
        .onConflictDoUpdate({
          target: siteMetrics.code,
          set: {
            label: metric.label,
            category: metric.category,
            unit: metric.unit,
            metricType: metric.metricType,
            isSystemDefault: metric.isSystemDefault,
            isActive: metric.isActive,
            displayOrder: metric.displayOrder,
            description: metric.description,
            sportAssociations: metric.sportAssociations,
            decimalPrecision: metric.decimalPrecision,
            color: metric.color,
            icon: metric.icon,
          },
        });
    }

    console.log(`✅ Successfully seeded ${metrics.length} default metrics`);
    await client.end();
    process.exit(0);
  } catch (error) {
    console.error('❌ Error seeding metrics:', error);
    await client.end();
    process.exit(1);
  }
}

seedMetrics();

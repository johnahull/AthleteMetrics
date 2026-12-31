# Mobile Chart Optimization

## Responsive Charts

### 1. Responsive Chart Wrapper

**Location**: `packages/web/src/components/charts/responsive-chart-wrapper.tsx`

**Features**:
- Automatic height adjustment based on viewport
- Horizontal scrolling support for wide charts
- Customizable mobile/desktop heights

**Usage**:
```typescript
<ResponsiveChartWrapper mobileHeight={300} desktopHeight={400}>
  <Line data={chartData} options={chartOptions} />
</ResponsiveChartWrapper>
```

### 2. Responsive Chart Options Utility

**Location**: `packages/web/src/utils/responsive-chart-options.ts`

**Features**:
- Mobile-optimized font sizes (10-12px mobile vs 11-13px desktop)
- Touch-friendly interactions (larger hit radius on mobile)
- Simplified grid lines on mobile
- Legend positioning (bottom on mobile, top on desktop)
- Rotated x-axis labels on mobile for better fit

**Usage**:
```typescript
import { mergeChartOptions } from '@/utils/responsive-chart-options';
import { useIsMobile } from '@/hooks/use-mobile';

const isMobile = useIsMobile();

const baseOptions: ChartOptions<'line'> = {
  // Your custom options
};

const options = mergeChartOptions(baseOptions, isMobile);
```

**Responsive Settings Applied**:

| Feature | Mobile (<768px) | Desktop (≥768px) |
|---------|-----------------|------------------|
| Chart Height | 300px | 400px |
| Legend Position | Bottom | Top |
| Legend Font Size | 11px | 12px |
| Title Font Size | 14px | 16px |
| Axis Label Size | 10px | 11px |
| Point Radius | 2px | 3px |
| Point Hit Radius | 10px | 5px |
| X-Axis Label Rotation | 45° | 0° |
| X-Axis Grid Lines | Hidden | Visible |
| Tooltip Mode | Nearest | Index |

### 3. Updated Charts

The following charts have been updated with responsive support:
- **MultiLineChart** (packages/web/src/components/charts/MultiLineChart.tsx)

**Additional charts can be updated using the same pattern**:
1. Import `ResponsiveChartWrapper` and `mergeChartOptions`
2. Add `useIsMobile()` hook
3. Merge options with `mergeChartOptions(baseOptions, isMobile)`
4. Wrap chart component in `ResponsiveChartWrapper`

### 4. Implementation Example
```typescript
import { ResponsiveChartWrapper } from '@/components/charts/responsive-chart-wrapper';
import { mergeChartOptions } from '@/utils/responsive-chart-options';
import { useIsMobile } from '@/hooks/use-mobile';

function MyChart({ data }: { data: any }) {
  const isMobile = useIsMobile();

  const baseOptions = {
    // Your custom chart options
  };

  const options = mergeChartOptions(baseOptions, isMobile);

  return (
    <ResponsiveChartWrapper mobileHeight={300} desktopHeight={400}>
      <Line data={data} options={options} />
    </ResponsiveChartWrapper>
  );
}
```

## Troubleshooting

### Charts Not Responsive

**Symptoms**: Charts maintain same size on mobile

**Solutions**:
1. Ensure `ResponsiveChartWrapper` is used
2. Verify `useIsMobile()` hook is called
3. Check that options are merged with `mergeChartOptions()`
4. Clear browser cache and rebuild

## Future Enhancements

### Chart Enhancements
- [ ] Apply responsive patterns to all chart types
- [ ] Pinch-to-zoom for mobile charts
- [ ] Swipe navigation for chart series
- [ ] Voice-over support for chart data
- [ ] Haptic feedback on data point interaction

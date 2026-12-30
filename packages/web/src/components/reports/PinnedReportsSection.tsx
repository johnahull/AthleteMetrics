import { useState } from 'react';
import { Pin, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { useReportsWithFilters, useUnpinReport } from '@/hooks/use-reports';
import type { Report, ReportWithSentStatus } from '@/types/report-types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ReportCard } from './ReportCard';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';

interface PinnedReportsSectionProps {
  organizationId?: string;
  onReportClick?: (report: Report) => void;
  onDelete?: (reportId: string, e: React.MouseEvent) => void;
  onArchive?: (reportId: string, e: React.MouseEvent) => void;
  defaultCollapsed?: boolean;
  includeArchived?: boolean;
  // Selection mode props
  isSelectionMode?: boolean;
  selectedReportIds?: Set<string>;
  onToggleSelection?: (report: ReportWithSentStatus) => void;
}

export function PinnedReportsSection({
  organizationId,
  onReportClick,
  onDelete,
  onArchive,
  defaultCollapsed = false,
  includeArchived = false,
  isSelectionMode = false,
  selectedReportIds,
  onToggleSelection,
}: PinnedReportsSectionProps) {
  const [isOpen, setIsOpen] = useState(!defaultCollapsed);

  // Fetch only pinned reports
  const { data, isLoading, error } = useReportsWithFilters(
    organizationId || '',
    { pinned: true, includeArchived },
    { limit: 10, offset: 0 }
  );

  const unpinReport = useUnpinReport();

  const reports = data?.reports || [];
  const pinnedCount = data?.pagination.total || 0;

  // Don't render section if no pinned reports
  if (!isLoading && !error && reports.length === 0) {
    return null;
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-8 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" />
        Loading pinned reports...
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          Failed to load pinned reports. Please try again later.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} className="space-y-4">
      <div className="flex items-center justify-between">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="flex items-center gap-2 p-0 hover:bg-transparent">
            {isOpen ? (
              <ChevronDown className="h-5 w-5 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-5 w-5 text-muted-foreground" />
            )}
            <div className="flex items-center gap-2">
              <Pin className="h-5 w-5 text-primary" />
              <h2 className="text-xl font-semibold">Pinned Reports</h2>
              <Badge variant="secondary">{pinnedCount}</Badge>
            </div>
          </Button>
        </CollapsibleTrigger>

        {/* Pin limit indicator */}
        {pinnedCount >= 8 && (
          <div className="text-sm text-muted-foreground">
            {pinnedCount === 10 ? (
              <Badge variant="destructive">Maximum 10 reports pinned</Badge>
            ) : (
              <Badge variant="secondary">{pinnedCount} of 10 pinned</Badge>
            )}
          </div>
        )}
      </div>

      <CollapsibleContent className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {reports.map((report) => (
            <ReportCard
              key={report.id}
              report={report as unknown as ReportWithSentStatus}
              pinned
              pinMutation={unpinReport}
              onReportClick={onReportClick}
              onDelete={onDelete}
              onArchive={onArchive}
              isSelectionMode={isSelectionMode}
              isSelected={selectedReportIds?.has(report.id) ?? false}
              onToggleSelection={onToggleSelection}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

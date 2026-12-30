import { Pin, Trash2, CheckCircle, Archive } from 'lucide-react';
import { format } from 'date-fns';
import type { Report, ReportWithSentStatus } from '@/types/report-types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';

interface ReportCardProps {
  report: ReportWithSentStatus;
  /** The card sits in the pinned section: its pin button unpins */
  pinned: boolean;
  /** Pins or unpins, by section */
  pinMutation: { mutate: (reportId: string) => void; isPending: boolean };
  onReportClick?: (report: Report) => void;
  onDelete?: (reportId: string, e: React.MouseEvent) => void;
  onArchive?: (reportId: string, e: React.MouseEvent) => void;
  isSelectionMode: boolean;
  isSelected: boolean;
  onToggleSelection?: (report: ReportWithSentStatus) => void;
}

/** One report in the pinned and recent sections of the reports page */
export function ReportCard({
  report,
  pinned,
  pinMutation,
  onReportClick,
  onDelete,
  onArchive,
  isSelectionMode,
  isSelected,
  onToggleSelection,
}: ReportCardProps) {
  const pinLabel = pinned ? 'Unpin report' : 'Pin report';
  const isIndividual = report.reportType === 'individual';
  const canSelect = isSelectionMode && isIndividual;

  return (
    <Card
      className={`hover:shadow-md transition-shadow cursor-pointer relative ${
        isSelected ? 'ring-2 ring-primary' : ''
      } ${isSelectionMode && !isIndividual ? 'opacity-50' : ''}`}
      data-testid={`${report.reportType}-report-${report.id}`}
    >
      <button
        onClick={() => {
          if (canSelect && onToggleSelection) {
            onToggleSelection(report);
          } else if (!isSelectionMode) {
            onReportClick?.(report);
          }
        }}
        className="text-left w-full"
        disabled={isSelectionMode && !isIndividual}
      >
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            {/* Checkbox for selection mode */}
            {isSelectionMode && (
              <div className="shrink-0 pt-1" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={isSelected}
                  onCheckedChange={() => {
                    if (canSelect && onToggleSelection) {
                      onToggleSelection(report);
                    }
                  }}
                  disabled={!isIndividual}
                  aria-label={`Select ${report.name}`}
                  data-testid={`select-report-${report.id}`}
                />
              </div>
            )}

            <div className="flex-1 min-w-0">
              <CardTitle className="text-base truncate">{report.name}</CardTitle>
              {report.description && (
                <CardDescription className="text-sm line-clamp-2 mt-1">
                  {report.description}
                </CardDescription>
              )}
            </div>

            {!isSelectionMode && (
              <div className="flex items-center gap-1">
                {/* Pin / unpin button */}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation(); // Prevent card click
                    pinMutation.mutate(report.id);
                  }}
                  disabled={pinMutation.isPending}
                  title={pinLabel}
                  aria-label={pinLabel}
                >
                  <Pin className={`h-4 w-4 ${pinned ? 'fill-primary text-primary' : 'text-muted-foreground hover:text-primary'}`} />
                </Button>

                {/* Archive button */}
                {onArchive && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0 shrink-0"
                    onClick={(e) => onArchive(report.id, e)}
                    title="Archive report"
                    aria-label="Archive report"
                  >
                    <Archive className="h-4 w-4 text-muted-foreground hover:text-primary" />
                  </Button>
                )}

                {/* Delete button */}
                {onDelete && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0 shrink-0"
                    onClick={(e) => onDelete(report.id, e)}
                    title="Delete report"
                    aria-label="Delete report"
                  >
                    <Trash2 className="h-4 w-4 text-muted-foreground hover:text-destructive" />
                  </Button>
                )}
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="pt-0">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="capitalize">
                {report.reportType === 'eval' ? 'Eval report' : report.reportType}
              </Badge>
              <span>{format(new Date(report.createdAt), 'MMM dd, yyyy')}</span>
            </div>
            {/* Sent status badge for individual reports */}
            {isIndividual && report.sentToAthlete && (
              <Badge variant="secondary" className="text-xs flex items-center gap-1">
                <CheckCircle className="h-3 w-3" />
                Sent {format(new Date(report.sentToAthlete.sentAt), 'MMM d')}
              </Badge>
            )}
          </div>
        </CardContent>
      </button>
    </Card>
  );
}

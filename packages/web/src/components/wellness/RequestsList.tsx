import { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { X, QrCode, Trash2, Bell } from 'lucide-react';
import type { WellnessRequest, RequestStatus } from '@shared/wellness-types';
import { useCancelWellnessRequest, useDeleteWellnessRequest, useResendWellnessNotifications, useRequestCompletionRate } from '@/hooks/use-wellness-requests';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import QRCodeGenerator from './QRCodeGenerator';
import RequestRecipientsDialog, { answeredSummary, completionSummary } from './RequestRecipientsDialog';

/** Who has answered a standing (anytime) request, and the share of days answered over 7 and 28 days */
function StandingCompliance({ requestId, organizationId }: { requestId: string; organizationId: string }) {
  const { data, isLoading, isError } = useRequestCompletionRate(requestId, organizationId);
  if (isLoading) return <span className="text-gray-500">Loading…</span>;
  // A failed refetch keeps the figures already loaded
  if (isError && !data) return <span className="text-gray-500">Could not load</span>;
  if (!data?.windows) return <span className="text-gray-500">—</span>;
  if (data.total === 0) return <span className="text-gray-500">No athletes</span>;
  const { last7, last28 } = data.windows;
  return (
    <>
      <div>{answeredSummary(data)}</div>
      {/* Windows end yesterday (UTC); last28 has no possible day exactly when last7 has none */}
      {last7.possibleDays === 0 ? (
        <div className="text-gray-500">No complete days yet</div>
      ) : (
        <>
          <div className="text-gray-500">{`Last 7 days: ${last7.percentage}% of days answered`}</div>
          {last28.possibleDays > last7.possibleDays && (
            <div className="text-gray-500">{`Last 28 days: ${last28.percentage}% of days answered`}</div>
          )}
        </>
      )}
    </>
  );
}

interface RequestsListProps {
  requests: WellnessRequest[];
  organizationId: string;
}

export default function RequestsList({ requests, organizationId }: RequestsListProps) {
  const { toast } = useToast();
  const cancelRequest = useCancelWellnessRequest(organizationId);
  const deleteRequest = useDeleteWellnessRequest(organizationId);
  const resendNotifications = useResendWellnessNotifications(organizationId);
  const [statusFilter, setStatusFilter] = useState<RequestStatus | 'all'>('all');
  const [viewingQRRequest, setViewingQRRequest] = useState<WellnessRequest | null>(null);
  const [openRequestId, setOpenRequestId] = useState<string | null>(null);
  // Looked up by id so the dialog follows a refreshed list
  const openRequest = requests.find((request) => request.id === openRequestId);

  const filteredRequests = requests.filter((request) => {
    if (statusFilter === 'all') return true;
    return request.status === statusFilter;
  });

  const handleCancel = async (requestId: string) => {
    if (window.confirm('Are you sure you want to cancel this request?')) {
      try {
        await cancelRequest.mutateAsync(requestId);
        toast({
          title: 'Success',
          description: 'Request cancelled successfully',
        });
      } catch (error) {
        toast({
          title: 'Error',
          description: 'Failed to cancel request',
          variant: 'destructive',
        });
      }
    }
  };

  const handleDelete = async (requestId: string) => {
    if (window.confirm('Are you sure you want to permanently delete this request? This action cannot be undone.')) {
      try {
        await deleteRequest.mutateAsync(requestId);
        toast({
          title: 'Success',
          description: 'Request deleted successfully',
        });
      } catch (error) {
        toast({
          title: 'Error',
          description: 'Failed to delete request',
          variant: 'destructive',
        });
      }
    }
  };

  const handleResendNotifications = async (requestId: string) => {
    try {
      const result = await resendNotifications.mutateAsync(requestId);
      const { sent, failed, noSubscription } = result.results;

      if (sent > 0) {
        toast({
          title: 'Notifications Sent',
          description: `Sent ${sent} notification${sent !== 1 ? 's' : ''}${noSubscription > 0 ? ` (${noSubscription} athlete${noSubscription !== 1 ? 's' : ''} have no push enabled)` : ''}`,
        });
      } else if (noSubscription > 0) {
        toast({
          title: 'No Notifications Sent',
          description: `${noSubscription} athlete${noSubscription !== 1 ? 's' : ''} do not have push notifications enabled`,
          variant: 'destructive',
        });
      } else {
        toast({
          title: 'No Notifications Sent',
          description: 'No athletes to notify',
          variant: 'destructive',
        });
      }
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error.message || 'Failed to resend notifications',
        variant: 'destructive',
      });
    }
  };

  // Check if request supports push notifications
  const supportsPushNotifications = (method: string) => {
    return method === 'magic_link' || method === 'athlete_account';
  };

  const getStatusBadge = (status: RequestStatus) => {
    const variants: Record<RequestStatus, any> = {
      active: 'default',
      completed: 'secondary',
      expired: 'destructive',
      cancelled: 'outline',
      scheduled: 'secondary',
    };
    return <Badge variant={variants[status]}>{status}</Badge>;
  };

  return (
    <>
      <div className="space-y-4">
        {/* Filter */}
        <div className="flex items-center gap-4">
          <Select
            value={statusFilter}
            onValueChange={(value: any) => setStatusFilter(value)}
          >
            <SelectTrigger className="w-48" data-testid="select-status-filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="active" data-testid="filter-active">Active</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="expired">Expired</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
          {statusFilter !== 'all' && (
            <Badge variant="outline" data-testid="status-filter-badge">
              {statusFilter}
            </Badge>
          )}
        </div>

        {/* Requests Table */}
        <div className="border rounded-md" data-testid="requests-list">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Template</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Distribution</TableHead>
                <TableHead>Completion</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredRequests.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-gray-500 py-8">
                    No wellness requests found
                  </TableCell>
                </TableRow>
              ) : (
                filteredRequests.map((request) => {
                  const { completion } = request;
                  const rate = completion?.total ? (completion.completed / completion.total) * 100 : 0;
                  return (
                    <TableRow
                      key={request.id}
                      data-testid={`request-row-${request.id}`}
                      className="cursor-pointer hover:bg-gray-50"
                      onClick={() => setOpenRequestId(request.id)}
                    >
                      <TableCell>
                        {/* No handler: its click reaches the row, which gives keyboard users the same action */}
                        <button type="button" className="font-medium text-left hover:underline">
                          {request.templateName || `Template #${request.templateId.slice(0, 8)}`}
                        </button>
                      </TableCell>
                      <TableCell data-testid={`request-status-${request.id}`}>
                        {getStatusBadge(request.status)}
                        {request.isStanding && (
                          <Badge variant="outline" className="ml-1">Anytime</Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{request.distributionMethod}</Badge>
                      </TableCell>
                      <TableCell>
                        {request.isStanding ? (
                          <div className="text-sm min-w-[150px]" data-testid={`completion-text-${request.id}`}>
                            <StandingCompliance requestId={request.id} organizationId={organizationId} />
                          </div>
                        ) : (
                        <div className="space-y-1 min-w-[150px]">
                          <div className="flex items-center justify-between text-sm">
                            <span data-testid={`completion-text-${request.id}`}>
                              {completion ? completionSummary(completion) : '—'}
                            </span>
                          </div>
                          <Progress
                            value={rate}
                            className="h-2"
                            data-testid={`progress-bar-${request.id}`}
                          />
                        </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <p className="text-sm">
                          {format(new Date(request.createdAt), 'MMM d, yyyy')}
                        </p>
                      </TableCell>
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <TooltipProvider>
                          <div className="flex gap-1">
                            {/* Resend notifications button - only for active magic_link/athlete_account */}
                            {request.status === 'active' && supportsPushNotifications(request.distributionMethod) && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleResendNotifications(request.id)}
                                    disabled={resendNotifications.isPending}
                                    data-testid={`button-resend-${request.id}`}
                                  >
                                    <Bell className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>Resend notifications</p>
                                </TooltipContent>
                              </Tooltip>
                            )}
                            {(request.distributionMethod === 'qr_code' || request.distributionMethod === 'team_link') && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setViewingQRRequest(request)}
                                    data-testid={`button-view-qr-${request.id}`}
                                  >
                                    <QrCode className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>View QR code</p>
                                </TooltipContent>
                              </Tooltip>
                            )}
                            {request.status === 'active' && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleCancel(request.id)}
                                    data-testid={`button-cancel-request-${request.id}`}
                                  >
                                    <X className="h-4 w-4" />
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p>Cancel request</p>
                                </TooltipContent>
                              </Tooltip>
                            )}
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleDelete(request.id)}
                                  data-testid={`button-delete-request-${request.id}`}
                                  className="text-red-600 hover:text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>
                                <p>Delete request</p>
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        </TooltipProvider>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {openRequest && (
        <RequestRecipientsDialog
          request={openRequest}
          organizationId={organizationId}
          onClose={() => setOpenRequestId(null)}
        />
      )}

      {/* QR Code Modal */}
      {viewingQRRequest && (
        <QRCodeGenerator
          request={viewingQRRequest}
          isOpen={!!viewingQRRequest}
          onClose={() => setViewingQRRequest(null)}
        />
      )}
    </>
  );
}

import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Trash2, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Panel, PanelBody, PanelHeading, PanelTitle } from '@/components/ui/panel';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useDeleteRequest, printRequestLabel } from '@/hooks';
import type { Request, Jurisdiction } from '@/types';
import { LABEL_DOWNLOAD_OPERATION } from '@/lib/api/requests';
import { reportUnexpectedError } from '@/lib/errorReporting';
import { RequestEditDialog } from './RequestEditDialog';

/** Toast body offering the label PDF when the print server can't print it. */
export function LabelPdfNotice({
  pdfUrl,
  printServerError,
}: {
  pdfUrl: string;
  printServerError: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span>{printServerError}</span>
      <a
        href={pdfUrl}
        target="_blank"
        rel="noopener"
        className="font-medium underline underline-offset-4"
      >
        Open label PDF
      </a>
      <span>Print it from the new tab (Ctrl+P).</span>
    </div>
  );
}

interface RequestListProps {
  requests: Request[];
  jurisdiction: Jurisdiction;
  inmateId: number;
  children?: React.ReactNode;
  focusRequestIndex?: number | null;
  /** The Print Label button of `focusRequestIndex` has been focused. */
  onRequestFocused?: () => void;
  onPrintLabel?: () => void;
}

export function RequestList({
  requests,
  jurisdiction,
  inmateId,
  children,
  focusRequestIndex,
  onRequestFocused,
  onPrintLabel,
}: RequestListProps) {
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [requestToDelete, setRequestToDelete] = useState<string | null>(null);
  const deleteRequestMutation = useDeleteRequest(jurisdiction, inmateId);
  const printButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const sortedRequests = [...requests].sort(
    (a, b) =>
      new Date(b.date_postmarked + 'T00:00:00').getTime() -
      new Date(a.date_postmarked + 'T00:00:00').getTime()
  );

  // Focus print button when a new request is created. Focusing it consumes
  // the request (onRequestFocused), so a later reload of the list (an edit, a
  // delete) doesn't pull the focus back to it, where Enter would reprint.
  useEffect(() => {
    if (focusRequestIndex !== null && focusRequestIndex !== undefined) {
      // Retry mechanism to wait for DOM to update after query refetch
      let attempts = 0;
      const maxAttempts = 10;
      let timer: ReturnType<typeof setTimeout>;

      const tryFocus = () => {
        const button = printButtonRefs.current.get(focusRequestIndex);
        if (button) {
          button.focus();
          onRequestFocused?.();
        } else if (attempts < maxAttempts) {
          attempts++;
          timer = setTimeout(tryFocus, 100);
        }
      };

      // Start trying after a small initial delay
      timer = setTimeout(tryFocus, 100);
      return () => clearTimeout(timer);
    }
  }, [focusRequestIndex, requests, onRequestFocused]);

  const handleDeleteClick = (code: string) => {
    setRequestToDelete(code);
    setDeleteDialogOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (requestToDelete === null) return;

    try {
      await deleteRequestMutation.mutateAsync(requestToDelete);
      setDeleteDialogOpen(false);
      setRequestToDelete(null);
      toast.success('Request deleted');
    } catch (error) {
      console.error('Failed to delete request:', error);
      toast.error('Failed to delete request. Please try again.');
      // Keep dialog open on error so user can see the error message
    }
  };

  const handlePrint = async (code: string) => {
    try {
      const result = await printRequestLabel(code);
      if (result.method === 'print-server') {
        toast.success('Label sent to the label printer');
      } else {
        // A link, not window.open: the click's user activation may have
        // expired by now, and a popup opened without it gets blocked.
        toast.warning('Print server unavailable', {
          description: (
            <LabelPdfNotice pdfUrl={result.pdfUrl} printServerError={result.printServerError} />
          ),
          duration: Infinity,
          closeButton: true,
        });
      }
      onPrintLabel?.();
    } catch (error) {
      console.error('Failed to print label:', error);
      reportUnexpectedError('RequestList.print', error, LABEL_DOWNLOAD_OPERATION);
      toast.error(`Failed to print label: ${error}`);
    }
  };

  return (
    <>
      <Panel>
        <PanelHeading>
          <PanelTitle>Package Requests ({requests.length})</PanelTitle>
        </PanelHeading>
        <PanelBody className="flex flex-col gap-4">
          <div className="flex-1 max-h-[250px] overflow-y-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-2 font-semibold">Postmark</th>
                  <th className="py-2 font-semibold">Action</th>
                  <th className="w-10" />
                  <th className="w-10" />
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {sortedRequests.map((request) => (
                  <tr
                    key={request.code}
                    className="group border-b last:border-b-0 hover:bg-muted/50"
                    title={`Processed ${request.date_processed}`}
                  >
                    <td className="py-1.5">{request.date_postmarked}</td>
                    <td className="py-1.5">{request.action}</td>
                    <td className="py-1.5">
                      {request.action !== 'Tossed' && (
                        <Button
                          ref={(el) => {
                            if (el) {
                              printButtonRefs.current.set(request.index, el);
                            } else {
                              printButtonRefs.current.delete(request.index);
                            }
                          }}
                          size="sm"
                          variant="outline"
                          onClick={() => handlePrint(request.code)}
                          aria-label="Print request label"
                        >
                          <Printer className="h-4 w-4" />
                        </Button>
                      )}
                    </td>
                    <td className="py-1.5">
                      <RequestEditDialog
                        request={request}
                        jurisdiction={jurisdiction}
                        inmateId={inmateId}
                        printButton={() => printButtonRefs.current.get(request.index)}
                      />
                    </td>
                    <td className="py-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={() => handleDeleteClick(request.code)}
                        disabled={deleteRequestMutation.isPending}
                        aria-label="Delete request"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {requests.length === 0 && (
              <p className="pt-2 text-sm text-muted-foreground">No requests yet.</p>
            )}
          </div>
          {children}
        </PanelBody>
      </Panel>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Request</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this request? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>

          {deleteRequestMutation.isError && (
            <Alert variant="destructive">
              <AlertDescription>Failed to delete request. Please try again.</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleConfirmDelete}
              disabled={deleteRequestMutation.isPending}
            >
              {deleteRequestMutation.isPending ? 'Deleting...' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

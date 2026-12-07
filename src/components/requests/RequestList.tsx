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
import { useDeleteRequest, printRequestLabel, writeMayHaveLanded } from '@/hooks';
import { ApiError, refusalReason } from '@/lib/api/client';
import { getPackage } from '@/lib/api/packages';
import type { Request, Jurisdiction, PackageItem } from '@/types';
import { LABEL_DOWNLOAD_OPERATION } from '@/lib/api/requests';
import { reportUnexpectedError } from '@/lib/errorReporting';
import { REQUEST_DELETED_MESSAGE } from './messages';
import { RequestEditDialog } from './RequestEditDialog';

/**
 * The books of the package about to be deleted: being loaded, loaded (with
 * the contents revision they were shown at), none (a tossed request has no
 * package; nor has one the server says was tossed or is gone), or failed to
 * load (the volunteer can retry). Without books loaded, the delete goes
 * without them, which the server refuses if there are any. Each outcome
 * carries the code of the request it is for, and counts only for that
 * request's confirmation (`contentsFor`).
 */
type DeleteContents =
  | { status: 'loading' }
  | { status: 'loaded'; code: string; items: PackageItem[]; revision: number }
  | { status: 'none'; code: string }
  | { status: 'failed'; code: string };

/** `contents` as the confirmation for `code` may use them: another
 * request's are still loading, as far as it is concerned. */
function contentsFor(contents: DeleteContents, code: string | null): DeleteContents {
  return contents.status !== 'loading' && contents.code !== code ? { status: 'loading' } : contents;
}

const DELETE_FAILED_MESSAGE = 'The request could not be deleted. Try again.';

const DELETE_UNCONFIRMED_MESSAGE =
  "The delete couldn't be confirmed. Check the request in the list before trying again.";

/**
 * Why the delete failed. Without an answer, or with a 5xx, it may have been
 * done (`writeMayHaveLanded`; the list reloads), so it is unconfirmed.
 * Otherwise it is the server's own reason for a refusal (a 409 when the
 * books changed or one is registered), else a generic one: a 422 has no
 * reason a volunteer can act on (`refusalReason`).
 */
function deleteErrorMessage(error: unknown): string {
  if (writeMayHaveLanded(error)) return DELETE_UNCONFIRMED_MESSAGE;
  return refusalReason(error) ?? DELETE_FAILED_MESSAGE;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

function booksText(count: number): string {
  return count === 1 ? '1 book' : `${count} books`;
}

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
  const [deleteContents, setDeleteContents] = useState<DeleteContents>({ status: 'loading' });
  // Whether the delete dialog is open, set as soon as it opens or its
  // dismissal starts: during the closing animation the focused Delete
  // button is still mounted, and Enter on it must do nothing.
  const deleteDialogShown = useRef(false);
  // Set while the DELETE is in flight: until it has answered, the dialog
  // can't be dismissed (Escape, outside click, Cancel, the X) nor submitted
  // again. A ref, so a press right after the first sees it before a render.
  const deleting = useRef(false);
  // The same as state, for rendering and for the cleanup effect below: no
  // other request's delete can be opened, and the confirmation's state is
  // kept, until the DELETE has answered.
  const [deleteInFlight, setDeleteInFlight] = useState(false);
  // The request the confirmation is for, set as it opens: books are only
  // ever loaded for it.
  const deleteFor = useRef<string | null>(null);
  // Counts the confirmation's openings; it moves on when the confirmation is
  // cleared or the list goes away, so a DELETE's late answer can tell.
  const deleteOpening = useRef(0);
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

  // Each load gets a number; only the latest one's result is shown, so a late
  // load (another request's, or an earlier opening's) can't replace it.
  const deleteLoad = useRef(0);

  const loadDeleteContents = (code: string) => {
    if (deleteFor.current !== code) return;
    const load = ++deleteLoad.current;
    setDeleteContents({ status: 'loading' });
    getPackage(code).then(
      (pkg) => {
        if (deleteLoad.current !== load) return;
        setDeleteContents({
          status: 'loaded',
          code,
          items: pkg.items,
          revision: pkg.request.contents_revision,
        });
      },
      (error) => {
        // Only a 5xx or an unreadable answer is reported: a 404 (deleted
        // elsewhere) or 409 (tossed since) is the delete's to explain.
        reportUnexpectedError('RequestList.deleteBooks', error);
        if (deleteLoad.current !== load) return;
        // A 409 (tossed at another station: no package) or a 404 (gone) is
        // an answer, which a retry would only repeat: no books to show. The
        // plain delete then goes, or meets the 404 itself.
        const answered =
          error instanceof ApiError && (error.status === 409 || error.status === 404);
        setDeleteContents({ status: answered ? 'none' : 'failed', code });
      }
    );
  };

  const handleDeleteClick = (request: Request) => {
    if (deleting.current) return;
    deleteRequestMutation.reset();
    deleteOpening.current++;
    deleteFor.current = request.code;
    setRequestToDelete(request.code);
    deleteDialogShown.current = true;
    setDeleteDialogOpen(true);
    if (request.action === 'Tossed') {
      // No package to load (the server would refuse, 409); this also drops
      // any load still in flight from an earlier opening.
      deleteLoad.current++;
      setDeleteContents({ status: 'none', code: request.code });
    } else {
      loadDeleteContents(request.code);
    }
  };

  // The list may reload without the request (deleted after all, by an
  // unconfirmed delete or at another station): the dialog goes with its row.
  const deleteRowShown = requests.some((request) => request.code === requestToDelete);
  const { reset: resetDeleteMutation, error: deleteError } = deleteRequestMutation;

  // And its state goes too, with any books load still to come: a later
  // (stale) list showing the request again must not reopen the dialog. Not
  // while its DELETE is in flight: the answer still belongs to it.
  useEffect(() => {
    if (requestToDelete === null || deleteRowShown || deleteInFlight) return;
    // A refusal the open dialog was showing (or about to show: a stale
    // reload dropped the row while the DELETE was in flight) would go with
    // it, its reason unread: say it in a toast instead. Not a 404, already
    // toasted, nor an unconfirmed delete, which the row's going answers.
    if (
      deleteDialogOpen &&
      deleteError &&
      !isNotFound(deleteError) &&
      !writeMayHaveLanded(deleteError)
    ) {
      toast.error(deleteErrorMessage(deleteError));
    }
    deleteLoad.current++;
    deleteOpening.current++;
    deleteFor.current = null;
    deleteDialogShown.current = false;
    setDeleteDialogOpen(false);
    setRequestToDelete(null);
    setDeleteContents({ status: 'loading' });
    resetDeleteMutation();
  }, [
    requestToDelete,
    deleteRowShown,
    deleteInFlight,
    deleteDialogOpen,
    deleteError,
    resetDeleteMutation,
  ]);

  // The list going away (another inmate) ends the confirmation too.
  useEffect(
    () => () => {
      deleteOpening.current++;
      deleteFor.current = null;
    },
    []
  );
  const contents = contentsFor(deleteContents, requestToDelete);
  const books = contents.status === 'loaded' ? contents.items : [];
  const registeredBooks = books.filter((item) => item.registered_at);

  const closeDeleteDialog = () => {
    if (deleting.current) return;
    deleteDialogShown.current = false;
    setDeleteDialogOpen(false);
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialogShown.current || !deleteRowShown || deleting.current) return;
    if (requestToDelete === null || contents.status === 'loading') return;

    // The opening that sends it: its answer acts on the dialog only while
    // the dialog is still that opening's (not once the list is gone).
    const opening = deleteOpening.current;
    const code = requestToDelete;
    const deletedText =
      books.length > 0 ? `Request and its ${booksText(books.length)} deleted` : 'Request deleted';
    deleting.current = true;
    setDeleteInFlight(true);
    try {
      await deleteRequestMutation.mutateAsync({
        code,
        // Sent even with no books shown, so one added since is refused as
        // a change to what was shown, not as books to delete first.
        contentsRevision: contents.status === 'loaded' ? contents.revision : undefined,
      });
    } catch (error) {
      deleting.current = false;
      setDeleteInFlight(false);
      console.error('Failed to delete request:', error);
      if (isNotFound(error)) {
        // Deleted elsewhere first: nothing left to confirm. The list reloads
        // without it (useDeleteRequest).
        toast.error(REQUEST_DELETED_MESSAGE);
        if (deleteOpening.current === opening) closeDeleteDialog();
      } else if (deleteOpening.current !== opening) {
        // No dialog left to say it in.
        toast.error(deleteErrorMessage(error));
      } else if (error instanceof ApiError && error.status === 409) {
        // The dialog stays open with the reason; show the current books again.
        loadDeleteContents(code);
      }
      return;
    }
    deleting.current = false;
    setDeleteInFlight(false);
    toast.success(deletedText);
    if (deleteOpening.current !== opening) return;
    closeDeleteDialog();
    setRequestToDelete(null);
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
                        onClick={() => handleDeleteClick(request)}
                        disabled={deleteInFlight}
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

      <Dialog
        open={deleteDialogOpen && (deleteRowShown || deleteInFlight)}
        onOpenChange={(next) => {
          if (!next) closeDeleteDialog();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Request</DialogTitle>
            <DialogDescription>
              {contents.status === 'loading'
                ? "Checking the package's books..."
                : books.length > 0
                  ? `This request's package has ${booksText(books.length)} recorded. Deleting the request also deletes ${books.length === 1 ? 'that book' : 'these books'}. This can't be undone.`
                  : 'Are you sure you want to delete this request? This action cannot be undone.'}
            </DialogDescription>
          </DialogHeader>

          {contents.status === 'failed' && (
            <Alert>
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>
                  The package's books couldn't be loaded. Retry to see them: without them, Delete
                  works only if the request has no books.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => requestToDelete !== null && loadDeleteContents(requestToDelete)}
                  disabled={deleteInFlight}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {books.length > 0 && (
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
              {books.map((item) => (
                <li key={item.id}>
                  “{item.title}” by {item.author}
                  {item.registered_at && (
                    <span className="text-muted-foreground"> (registered on the portal)</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {registeredBooks.length > 0 && (
            <Alert variant="destructive">
              <AlertDescription>
                This request can't be deleted: {booksText(registeredBooks.length)}{' '}
                {registeredBooks.length === 1 ? 'is' : 'are'} already registered on the TDCJ portal.
              </AlertDescription>
            </Alert>
          )}

          {/* A 404 closes the dialog and says so in a toast (handleConfirmDelete). */}
          {deleteRequestMutation.isError && !isNotFound(deleteRequestMutation.error) && (
            <Alert variant="destructive">
              <AlertDescription>{deleteErrorMessage(deleteRequestMutation.error)}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={closeDeleteDialog} disabled={deleteInFlight}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleConfirmDelete}
              disabled={
                deleteInFlight || contents.status === 'loading' || registeredBooks.length > 0
              }
            >
              {deleteInFlight
                ? 'Deleting...'
                : books.length > 0
                  ? `Delete request and ${booksText(books.length)}`
                  : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

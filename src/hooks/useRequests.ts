import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createRequest,
  updateRequest,
  deleteRequest,
  getRequestLabel,
  getRequestLabelPdfUrl,
  getInmateWarnings,
  validateRequest,
  validateRequestUpdate,
} from '@/lib/api';
import { ApiError } from '@/lib/api/client';
import { printLabelViaPrintServer } from '@/lib/printServer';
import type { Inmate, Jurisdiction, RequestCreate, RequestUpdate } from '@/types';

export function useInmateWarnings(jurisdiction: Jurisdiction, inmateId: number) {
  return useQuery({
    queryKey: ['inmates', jurisdiction, inmateId, 'warnings'],
    queryFn: () => getInmateWarnings(jurisdiction, inmateId),
  });
}

export function useCreateRequest(jurisdiction: Jurisdiction, inmateId: number) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: RequestCreate) => createRequest(jurisdiction, inmateId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inmates', jurisdiction, inmateId] });
    },
  });
}

/**
 * Whether a failed write to a request (an edit, a delete) may still have
 * been done: there was no answer (a network failure, none before the call's
 * deadline, an unreadable body), or a 5xx, which may come from a proxy after the backend wrote (a 502 when
 * the answer was lost). Only a 4xx is a clean refusal.
 */
export function writeMayHaveLanded(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500;
}

/**
 * Correct a request in place. The saved request replaces its row in the
 * cached inmate (`useInmate`'s query) at once, so the list shows the edit
 * (and, for a request now Filled, its Print Label button) when the edit
 * dialog closes; the inmate and its warnings then reload in the background,
 * not awaited: the edit has committed, and a slow or failed reload must not
 * hold the dialog at "Saving...".
 */
export function useUpdateRequest(jurisdiction: Jurisdiction, inmateId: number) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ code, data }: { code: string; data: RequestUpdate }) =>
      updateRequest(code, data),
    // Offline, react-query would hold the PUT and send it on reconnect, long
    // after the dialog could be gone; sent at once, it fails at once instead.
    networkMode: 'always',
    onSuccess: async (saved) => {
      const inmateKey = ['inmates', jurisdiction, inmateId];
      // A load of the inmate already in flight may have read the request
      // before the edit: cancelled, it can't overwrite the saved row after.
      await queryClient.cancelQueries({ queryKey: inmateKey, exact: true });
      queryClient.setQueryData<Inmate>(
        inmateKey,
        (inmate) =>
          inmate && {
            ...inmate,
            requests: inmate.requests.map((request) =>
              request.code === saved.code ? saved : request
            ),
          }
      );
      void queryClient.invalidateQueries({ queryKey: inmateKey });
    },
    // The edit may have been saved (`writeMayHaveLanded`), or a 404 means the
    // request was deleted elsewhere: either way the list may be wrong, so
    // reload it to show the truth.
    onError: (error) => {
      if (writeMayHaveLanded(error) || (error instanceof ApiError && error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: ['inmates', jurisdiction, inmateId] });
      }
    },
  });
}

export function useDeleteRequest(jurisdiction: Jurisdiction, inmateId: number) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ code, contentsRevision }: { code: string; contentsRevision?: number }) =>
      deleteRequest(code, contentsRevision),
    // As for an edit: offline, it fails at once instead of being held and
    // sent on reconnect, long after the dialog could be gone.
    networkMode: 'always',
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inmates', jurisdiction, inmateId] });
    },
    // The delete may have been done (`writeMayHaveLanded`), or a 404 means
    // the request was deleted elsewhere: either way the list may be wrong,
    // so reload it to show the truth.
    onError: (error) => {
      if (writeMayHaveLanded(error) || (error instanceof ApiError && error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: ['inmates', jurisdiction, inmateId] });
      }
    },
  });
}

export function useValidateRequest(jurisdiction: Jurisdiction, inmateId: number) {
  return useMutation({
    mutationFn: (data: RequestCreate) => validateRequest(jurisdiction, inmateId, data),
  });
}

/**
 * The warnings for a request's correction. A 404 (the request was deleted
 * elsewhere) reloads the inmate, so its row goes away.
 */
export function useValidateRequestUpdate(jurisdiction: Jurisdiction, inmateId: number) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ code, data }: { code: string; data: RequestUpdate }) =>
      validateRequestUpdate(code, data),
    // As for the save: never held until the browser is back online.
    networkMode: 'always',
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['inmates', jurisdiction, inmateId] });
      }
    },
  });
}

export type PrintLabelResult =
  | { method: 'print-server' }
  | { method: 'browser'; printServerError: string; pdfUrl: string };

/**
 * Print a request label, given its code (e.g. `TEX-1234567-2`).
 *
 * First tries the print server for silent one-click printing. If it is
 * unreachable or errors, returns the URL of the label as a PDF for the caller
 * to offer as a link. The PDF page is exactly the label size, so the browser's
 * PDF viewer prints it without the scaling and margin problems of printing an
 * HTML page (notably in Firefox).
 *
 * The PDF is deliberately not opened here: by the time the print server has
 * failed, the click's user activation may have expired and `window.open`
 * would be blocked as a popup. A link the volunteer clicks never is.
 */
export async function printRequestLabel(code: string): Promise<PrintLabelResult> {
  const blob = await getRequestLabel(code);

  try {
    await printLabelViaPrintServer(blob);
    return { method: 'print-server' };
  } catch (error) {
    console.warn('Print server unavailable, falling back to the label PDF:', error);
    return {
      method: 'browser',
      printServerError: error instanceof Error ? error.message : String(error),
      pdfUrl: getRequestLabelPdfUrl(code),
    };
  }
}

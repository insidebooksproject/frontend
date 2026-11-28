import type {
  Request,
  RequestCreate,
  Jurisdiction,
  InmateWarnings,
  RequestValidationWarnings,
} from '@/types';
import { apiGet, apiPost, apiDelete, apiRequestInfo, ApiError, API_BASE_URL } from './client';

export async function createRequest(
  jurisdiction: Jurisdiction,
  inmateId: number,
  data: RequestCreate
): Promise<Request> {
  return apiPost<Request>(
    `/inmates/${encodeURIComponent(jurisdiction)}/${inmateId}/requests`,
    data,
    'api.requests.create'
  );
}

export async function deleteRequest(code: string): Promise<void> {
  return apiDelete<void>(`/requests/${encodeURIComponent(code)}`, 'api.requests.delete');
}

/** The operation name a label download's errors are reported under. */
export const LABEL_DOWNLOAD_OPERATION = 'api.labels.download';

/**
 * A request's label as a PNG. A failed answer throws an ApiError with its
 * status, whose message is the answer's text as before; its name stays
 * `Error`, so the toast that shows `${error}` reads as it always has.
 */
export async function getRequestLabel(code: string): Promise<Blob> {
  const path = `/requests/${encodeURIComponent(code)}/label`;
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
  });

  if (!response.ok) {
    const message = await response.text().catch(() => response.statusText);
    let body: unknown;
    try {
      body = JSON.parse(message);
    } catch {
      body = undefined;
    }
    const error = new ApiError(
      response.status,
      message,
      body,
      apiRequestInfo('GET', path, LABEL_DOWNLOAD_OPERATION)
    );
    error.name = 'Error';
    throw error;
  }

  return response.blob();
}

/**
 * URL of a request label as a one-page PDF sized exactly to the 85 x 32 mm
 * label stock, for printing from the browser when the print server is down.
 */
export function getRequestLabelPdfUrl(code: string): string {
  return `${API_BASE_URL}/requests/${encodeURIComponent(code)}/label.pdf`;
}

export async function getInmateWarnings(
  jurisdiction: Jurisdiction,
  inmateId: number
): Promise<InmateWarnings> {
  return apiGet<InmateWarnings>(
    `/inmates/${encodeURIComponent(jurisdiction)}/${inmateId}/warnings`,
    'api.inmates.warnings.get'
  );
}

export async function validateRequest(
  jurisdiction: Jurisdiction,
  inmateId: number,
  data: RequestCreate
): Promise<RequestValidationWarnings> {
  return apiPost<RequestValidationWarnings>(
    `/inmates/${encodeURIComponent(jurisdiction)}/${inmateId}/requests/validate`,
    data,
    'api.requests.validate'
  );
}

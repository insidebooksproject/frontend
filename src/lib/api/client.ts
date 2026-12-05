export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

/**
 * Which API call failed, for error reports: the method, the path as a route
 * template (`/requests/:id/items`, see `routeTemplate`) and a stable
 * operation name (`api.requests.items.get`) that the weekly digest groups by.
 */
export interface ApiRequestInfo {
  method: string;
  route: string;
  operation: string;
}

export class ApiError extends Error {
  status: number;
  /** The response body parsed as JSON, when it was JSON. */
  body?: unknown;
  /** The call that failed, when it went through this client. */
  request?: ApiRequestInfo;

  constructor(status: number, message: string, body?: unknown, request?: ApiRequestInfo) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.request = request;
  }
}

/**
 * An answer (2xx) whose body isn't the JSON expected. Still a SyntaxError,
 * with the original message, so callers that check for one see no change.
 */
export class ApiParseError extends SyntaxError {
  status: number;
  request: ApiRequestInfo;

  constructor(status: number, message: string, request: ApiRequestInfo) {
    super(message);
    this.name = 'SyntaxError';
    this.status = status;
    this.request = request;
  }
}

/** The fixed path segments of the API's routes; any other segment is an ID or code. */
const ROUTE_WORDS = new Set([
  'book-suggestions',
  'books',
  'clear',
  'comments',
  'delivery-latency',
  'inmate',
  'inmates',
  'items',
  'label',
  'label.pdf',
  'legacy',
  'lookups',
  'metrics',
  'pronouns',
  'requests',
  'server-config',
  'shipping-settings',
  'units',
  'upc',
  'validate',
  'warnings',
]);

/**
 * `path` (relative to the API base) as a route template: no query string,
 * and every segment that isn't one of the routes' fixed words replaced by
 * `:id`, e.g. `/requests/TEX-00012345-1/items/7` -> `/requests/:id/items/:id`.
 */
export function routeTemplate(path: string): string {
  const bare = path.split(/[?#]/, 1)[0];
  return bare
    .split('/')
    .map((segment) => (segment === '' || ROUTE_WORDS.has(segment) ? segment : ':id'))
    .join('/');
}

export function apiRequestInfo(method: string, path: string, operation: string): ApiRequestInfo {
  return { method, route: routeTemplate(path), operation };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Extracts a human-readable error message from response text.
 * Attempts to parse as JSON and extract from common error fields (detail, message, error).
 * Falls back to raw text if JSON parsing fails.
 */
function extractErrorMessage(text: string): string {
  if (!text) return '';

  try {
    const json = JSON.parse(text);
    // FastAPI uses 'detail', but check common alternatives
    const message = json.detail ?? json.message ?? json.error ?? text;
    // If the message field is an object/array, stringify it
    return typeof message === 'string' ? message : JSON.stringify(message);
  } catch {
    // Not valid JSON, return raw text
    return text;
  }
}

async function handleResponse<T>(response: Response, request: ApiRequestInfo): Promise<T> {
  if (!response.ok) {
    let message = response.statusText;
    let body: unknown;

    try {
      const text = await response.text();
      body = parseJson(text);
      const extracted = extractErrorMessage(text);
      if (extracted) {
        message = extracted;
      }
    } catch (error) {
      console.error('Failed to read error response:', error);
    }

    throw new ApiError(response.status, message, body, request);
  }

  // Handle 204 No Content (no response body)
  if (response.status === 204) {
    return undefined as T;
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ApiParseError(response.status, error.message, request);
    }
    throw error;
  }
}

/**
 * How long a write whose dialog waits for its answer may take, in ms, before
 * the browser gives up on it (a `TimeoutError`, handled as no answer). Just
 * above nginx's `proxy_read_timeout` for `/api/` (60 s, nginx.conf): a slow
 * backend is answered by nginx's 504 first, and only a dead connection is
 * cut here.
 */
export const WRITE_DEADLINE_MS = 70_000;

/** Per-call options: `timeoutMs` aborts the call after that long. */
export interface ApiCallOptions {
  timeoutMs?: number;
}

/** The `fetch` init for `options`' deadline: nothing without one. */
function deadline(options?: ApiCallOptions): { signal?: AbortSignal } {
  return options?.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(options.timeoutMs) };
}

/**
 * The API helpers each take an `operation`: a stable name for the call
 * (`api.<resource>.<action>`), sent as the `logger` of an error report so
 * the weekly digest can tell one failing call from another.
 */
export async function apiGet<T>(path: string, operation: string): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  });
  return handleResponse<T>(response, apiRequestInfo('GET', path, operation));
}

export async function apiPost<T>(
  path: string,
  body: unknown,
  operation: string,
  options?: ApiCallOptions
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    ...deadline(options),
  });
  return handleResponse<T>(response, apiRequestInfo('POST', path, operation));
}

export async function apiPut<T>(
  path: string,
  body: unknown,
  operation: string,
  options?: ApiCallOptions
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    ...deadline(options),
  });
  return handleResponse<T>(response, apiRequestInfo('PUT', path, operation));
}

export async function apiDelete<T>(
  path: string,
  operation: string,
  options?: ApiCallOptions
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
    },
    ...deadline(options),
  });
  return handleResponse<T>(response, apiRequestInfo('DELETE', path, operation));
}

/**
 * The server's own reason for refusing a call, fit to show a volunteer: the
 * `detail` text of a 4xx answer (FastAPI's HTTPException, e.g. a 409 or a
 * 404). Null for anything else: a 5xx body may be an nginx error page or a
 * traceback, a 422's `detail` is a list of field errors, and an error that
 * isn't an ApiError had no answer at all.
 */
export function refusalReason(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status >= 500) return null;
  const detail = (error.body as { detail?: unknown } | null | undefined)?.detail;
  return typeof detail === 'string' ? detail : null;
}

export interface FieldValidationError {
  /** Dotted path to the offending field, relative to the request body (e.g. `address.zipcode`). */
  field: string;
  message: string;
}

/**
 * Extracts per-field errors from a FastAPI 422 validation error.
 *
 * FastAPI reports validation failures as `{"detail": [{"loc": ["body", ...], "msg": "..."}]}`;
 * the client serialises that `detail` array into the ApiError message. Returns an empty array
 * when the error is not a 422 or its body is not in that shape.
 */
export function getValidationErrors(error: unknown): FieldValidationError[] {
  if (!(error instanceof ApiError) || error.status !== 422) return [];

  let detail: unknown;
  try {
    detail = JSON.parse(error.message);
  } catch {
    return [];
  }
  if (!Array.isArray(detail)) return [];

  return detail.flatMap((item) => {
    if (!item || !Array.isArray(item.loc) || typeof item.msg !== 'string') return [];
    const path = item.loc[0] === 'body' ? item.loc.slice(1) : item.loc;
    return [{ field: path.join('.'), message: item.msg }];
  });
}

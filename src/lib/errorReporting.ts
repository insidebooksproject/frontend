/**
 * Error reporting to the backend (`POST /api/client-errors`), which appends
 * each report to `client-errors.jsonl` on ibp-server for the weekly digest
 * (design: `docs/error-reporting.md` in the IBP meta repo).
 *
 * Reported: uncaught errors (`window` `error`), unhandled promise
 * rejections, errors an `ErrorBoundary` catches, and React Query errors
 * that are a 5xx answer or a response that failed to parse
 * (`shouldReportQueryError`). Not reported: network failures (the server
 * can't be reached to take them) and 4xx answers, which the pages handle.
 *
 * The same message is sent at most once a minute per tab. Reporting never
 * throws and is never itself reported: a report that fails is dropped.
 *
 * An API failure is reported under its operation (`logger`, e.g.
 * `api.items.create`) with a fixed message (`POST /api/requests/:id/items
 * failed with 500`), so the digest groups it by call; its status, operation
 * and the server's JSON `detail` (cut short) go in `data`. A body that isn't
 * JSON (a proxy's error page) is left out, and so is anything in a report
 * that looks like a secret (`redactSecrets`).
 */
import { API_BASE_URL, ApiError, ApiParseError, type ApiRequestInfo } from './api/client';

export const CLIENT_ERRORS_PATH = '/client-errors';
export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION || 'dev';

/** The same message is sent at most once in this many milliseconds. */
export const REPEAT_INTERVAL_MS = 60 * 1000;
/** The backend refuses a body over 16 KiB; stay under it. */
const MAX_BODY_BYTES = 15 * 1024;
const MAX_MSG_CHARS = 1000;
const MAX_EXC_CHARS = 8000;
const MAX_DETAIL_CHARS = 300;
const MAX_REMEMBERED = 200;

export interface ErrorReport {
  /** Where it came from, e.g. `window.onerror`, `ErrorBoundary`, or an API operation. */
  logger: string;
  msg: string;
  /** The JavaScript stack, when there is one. */
  exc?: string;
  level?: 'WARNING' | 'ERROR' | 'CRITICAL';
  /** Extra context; `url` (the page path) is always added. */
  data?: Record<string, unknown>;
}

const lastSent = new Map<string, number>();
let sending = false;

/** Forget which messages were sent (for tests). */
export function resetErrorReporting() {
  lastSent.clear();
  sending = false;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * `text` with any unpaired surrogate replaced by U+FFFD: JSON.stringify
 * writes one as a `\udXXX` escape, which the backend's strict parser
 * refuses (422), losing the whole report.
 */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, '\uFFFD');
}

/** `text` cut to at most `max` UTF-16 units, never inside a surrogate pair. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, end)}…`;
}

/** The page path, without the query string or fragment. */
function pagePath(): string {
  try {
    return window.location.pathname;
  } catch {
    return '';
  }
}

/** `read()`, or undefined if it throws (a getter on a thrown object can). */
function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const SECRET = '<secret>';
const SECRET_PATTERNS: [RegExp, string][] = [
  // An Authorization header's value.
  [/\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${SECRET}`],
  // A Healthchecks ping URL: its UUID is the check's credential.
  [
    /((?:hc-ping\.com|\/ping)\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    `$1${SECRET}`,
  ],
  // key=..., "token": "...", password: "several \"quoted\" words", also
  // inside JSON text (\"password\":\"...\"). The separator stays on one
  // line; a bare value is taken whole (a stack frame's :line:col is kept
  // apart by redactSecrets).
  [
    /(?<![A-Za-z0-9])(api[_-]?key|apikey|key|(?:access[_-]?|refresh[_-]?|session[_-]?)?token|secret|password|passwd|passphrase|authorization|signature|cookie)([ \t]*(?:\\?["'])?[ \t]*[:=][ \t]*)(?:\\"(?:\\\\\\"|[^"\n])*?(?<!\\)\\"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s"'&,;)}\]#]+)/gi,
    `$1$2${SECRET}`,
  ],
  // Keys with a known prefix (Anthropic/OpenAI, GitHub, Google, Tailscale,
  // EasyPost, Slack).
  [
    /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AIza[\w-]{30,}|tskey-[\w-]{10,}|EZ[AT]K\w{20,}|xox[abpr]-[\w-]{10,})/g,
    SECRET,
  ],
  // Any other long run of letters and digits mixed, as tokens are.
  [/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{32,}(?![\w-])/g, SECRET],
];

function redactText(text: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
}

// A stack frame, Chrome's (`    at f (url:1:2)`, `    at url:1:2`) or
// Firefox's (`f@url:1:2`), split into what comes before the URL, the URL,
// its :line:col and what follows.
const CHROME_FRAME = /^(\s*at\s(?:.*?\()?)(\S+?)(:\d+:\d+)(\)?\s*)$/;
const FIREFOX_FRAME = /^([^@\s]*@)(\S+?)(:\d+:\d+)(\s*)$/;

/**
 * `text` with anything that looks like a token, key or password replaced.
 * In a line that is a stack frame only its URL is scrubbed, so the frame
 * keeps its :line:col; anywhere else a value is replaced whole.
 */
export function redactSecrets(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const frame = CHROME_FRAME.exec(line) ?? FIREFOX_FRAME.exec(line);
      return frame ? `${frame[1]}${redactText(frame[2])}${frame[3]}${frame[4]}` : redactText(line);
    })
    .join('\n');
}

/** A `url:line:col` location (window.onerror's `data.source`): the URL scrubbed, the numbers kept. */
export function redactLocation(text: string): string {
  const match = /^(.*?)((?::\d+){1,2})$/s.exec(text);
  return match ? `${redactSecrets(match[1])}${match[2]}` : redactSecrets(text);
}

const CREDENTIAL_WORDS = new Set([
  'apikey',
  'auth',
  'authorization',
  'cookie',
  'cookies',
  'credential',
  'credentials',
  'passphrase',
  'passwd',
  'password',
  'pwd',
  'secret',
  'secrets',
  'session',
  'signature',
  'token',
  'tokens',
]);

/**
 * Whether a field's name says it holds a credential: one of its words
 * (`client_secret`, `x-api-key`, `accessToken`) is one of CREDENTIAL_WORDS
 * or `api key`. `author` and the like are not.
 */
export function credentialKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some(
    (word, i) => CREDENTIAL_WORDS.has(word) || (word === 'api' && words[i + 1] === 'key')
  );
}

/**
 * Every value sent (msg, exc, and any in data, however deep): one under a
 * field named for a credential replaced whole, whatever its shape; any
 * string with its secrets out and well-formed.
 */
function safeValues(key: string, value: unknown): unknown {
  if (key && credentialKey(key)) return SECRET;
  if (typeof value !== 'string') return value;
  return wellFormed(key === 'source' ? redactLocation(value) : redactSecrets(value));
}

/** The frame lines of a JavaScript stack, without the message lines Chrome starts it with. */
export function stackFrames(stack: string): string[] {
  return stack
    .split('\n')
    .filter((line) => /^\s+at\s/.test(line) || /^[^@\s]*@\S+:\d+:\d+\s*$/.test(line));
}

/** The server's `detail` (or `message`, `error`) from a JSON error body, cut short, secrets out. */
function serverDetail(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const fields = body as Record<string, unknown>;
  const detail = fields.detail ?? fields.message ?? fields.error;
  if (detail === undefined || detail === null) return undefined;
  const text = typeof detail === 'string' ? detail : safely(() => JSON.stringify(detail));
  return text ? truncate(redactSecrets(text), MAX_DETAIL_CHARS) : undefined;
}

export interface DescribedError {
  msg: string;
  exc?: string;
  /** The API operation, for an API failure. */
  logger?: string;
  data?: Record<string, unknown>;
}

function describeApiError(
  error: ApiError | ApiParseError,
  request: ApiRequestInfo | undefined
): DescribedError {
  const parse = error instanceof ApiParseError;
  const call = request ? `${request.method} ${API_BASE_URL}${request.route}` : 'API request';
  const msg = parse
    ? `${call}: unreadable answer (${error.status})`
    : `${call} failed with ${error.status}`;
  const stack = safely(() => error.stack);
  const frames = typeof stack === 'string' ? stackFrames(stack) : [];
  const data: Record<string, unknown> = { status: error.status };
  if (request) data.operation = request.operation;
  const detail = error instanceof ApiError ? serverDetail(error.body) : undefined;
  if (detail) data.detail = detail;
  return {
    msg,
    exc: [`${parse ? 'SyntaxError' : 'ApiError'}: ${msg}`, ...frames].join('\n'),
    logger: request?.operation,
    data,
  };
}

/**
 * What to report for anything thrown: an API failure as above; any other
 * error as `name: message` and its stack, which starts with the
 * `name: message` line as Chrome writes it (Firefox leaves it out). Never
 * throws, even when the error's own getters do.
 */
export function describeError(error: unknown): DescribedError {
  try {
    if (error instanceof ApiError || error instanceof ApiParseError) {
      return describeApiError(
        error,
        safely(() => error.request)
      );
    }
    if (error instanceof Error) {
      const name = safely(() => String(error.name)) ?? 'Error';
      const message = safely(() => String(error.message)) ?? '';
      const msg = `${name}: ${message}`;
      const stack = safely(() => error.stack);
      if (typeof stack !== 'string' || !stack) return { msg };
      return { msg, exc: stack.startsWith(msg) ? stack : `${msg}\n${stack}` };
    }
    return { msg: typeof error === 'string' ? error : `Non-Error thrown: ${String(error)}` };
  } catch {
    return { msg: 'Non-Error thrown' };
  }
}

/** Whether `message` may be sent now; marks it sent if so. */
function takeSlot(message: string, now: number): boolean {
  const last = lastSent.get(message);
  if (last !== undefined && now - last < REPEAT_INTERVAL_MS) return false;
  if (lastSent.size >= MAX_REMEMBERED) {
    for (const [key, time] of lastSent) {
      if (now - time >= REPEAT_INTERVAL_MS) lastSent.delete(key);
    }
    if (lastSent.size >= MAX_REMEMBERED) return false;
  }
  lastSent.set(message, now);
  return true;
}

function buildBody(report: ErrorReport): string {
  const event: Record<string, unknown> = {
    level: report.level ?? 'ERROR',
    app: 'frontend',
    version: APP_VERSION,
    logger: report.logger,
    msg: truncate(redactSecrets(report.msg), MAX_MSG_CHARS),
    data: { ...report.data, url: pagePath() },
  };
  if (report.exc) event.exc = truncate(redactSecrets(report.exc), MAX_EXC_CHARS);
  let body = JSON.stringify(event, safeValues);
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
    delete event.exc;
    event.data = { url: pagePath() };
    body = JSON.stringify(event, safeValues);
  }
  return body;
}

/**
 * Send one report. Never throws; a repeat of a message sent less than a
 * minute ago, and anything raised while reporting, are dropped.
 */
export function reportError(report: ErrorReport): void {
  if (sending) return; // an error raised by reporting itself
  sending = true;
  try {
    if (!takeSlot(report.msg, Date.now())) return;
    const sent = fetch(`${API_BASE_URL}${CLIENT_ERRORS_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: buildBody(report),
      keepalive: true,
    });
    Promise.resolve(sent).catch(() => {});
  } catch {
    // Reporting must never fail the page, nor report itself.
  } finally {
    sending = false;
  }
}

/**
 * A React Query error worth reporting: a 5xx answer, or a response that
 * failed to parse (`response.json()` raises a SyntaxError). Network
 * failures (a TypeError from fetch) and 4xx answers are not.
 */
export function shouldReportQueryError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500;
  return error instanceof SyntaxError;
}

/**
 * Report `error` as caught by `hook` (`window.onerror`, `ErrorBoundary`, ...).
 * An API failure goes under its operation, with `hook` in its data.
 */
export function reportCaught(hook: string, error: unknown, data?: Record<string, unknown>): void {
  try {
    const { logger, data: described, ...rest } = describeError(error);
    reportError({
      logger: logger ?? hook,
      ...rest,
      data: logger ? { ...described, ...data, hook } : data,
    });
  } catch {
    // never throw from an error handler
  }
}

/**
 * Report an error a page caught and showed the volunteer, if it is one
 * worth reporting (`shouldReportQueryError`): a 5xx or an unreadable answer.
 * `operation` names the call if the error doesn't (an unreadable body).
 */
export function reportUnexpectedError(hook: string, error: unknown, operation?: string): void {
  try {
    if (!shouldReportQueryError(error)) return;
    const { logger, data, ...rest } = describeError(error);
    const name = logger ?? operation;
    reportError({
      logger: name ?? hook,
      ...rest,
      data: { ...data, ...(name ? { operation: name, hook } : {}) },
    });
  } catch {
    // never throw from an error handler
  }
}

/** React Query's global `onError`: report what `shouldReportQueryError` takes. */
export function reportQueryError(source: 'query' | 'mutation', error: unknown): void {
  reportUnexpectedError(`react-query.${source}`, error);
}

/**
 * Report uncaught errors and unhandled rejections from the whole page.
 * Returns a function that removes the handlers.
 */
export function installErrorReporting(target: Window = window): () => void {
  const onError = (event: ErrorEvent) => {
    try {
      // A cross-origin script's error carries nothing to go on.
      if (!event.error && (!event.message || event.message === 'Script error.')) return;
      const where = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : '';
      reportCaught(
        'window.onerror',
        event.error ?? event.message,
        where ? { source: where } : undefined
      );
    } catch {
      // never throw from an error handler
    }
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    reportCaught('unhandledrejection', event.reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

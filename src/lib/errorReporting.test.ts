import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError, apiGet, apiPost } from './api/client';
import {
  credentialKey,
  describeError,
  installErrorReporting,
  redactSecrets,
  reportUnexpectedError,
  reportError,
  reportQueryError,
  resetErrorReporting,
  shouldReportQueryError,
  truncate,
  REPEAT_INTERVAL_MS,
} from './errorReporting';
import { createQueryClient } from './queryClient';

const fetchSpy = vi.fn();

function sentBodies(): Record<string, unknown>[] {
  return fetchSpy.mock.calls
    .filter(([url]) => url === '/api/client-errors')
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

describe('errorReporting', () => {
  const realFetch = window.fetch;

  beforeEach(() => {
    resetErrorReporting();
    fetchSpy.mockReset();
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));
    window.fetch = fetchSpy;
  });

  afterEach(() => {
    window.fetch = realFetch;
    vi.useRealTimers();
  });

  it('posts one event in the shared format with keepalive', () => {
    reportError({ logger: 'test', msg: 'Error: boom', exc: 'Error: boom\n at f', data: { a: 1 } });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/client-errors');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    const body = sentBodies()[0];
    expect(body).toEqual({
      level: 'ERROR',
      app: 'frontend',
      version: 'dev',
      logger: 'test',
      msg: 'Error: boom',
      exc: 'Error: boom\n at f',
      data: { a: 1, url: window.location.pathname },
    });
    expect(body).not.toHaveProperty('ts');
    expect(body).not.toHaveProperty('host');
  });

  it('sends the page path without the query string', () => {
    const before = window.location.href;
    window.history.replaceState(null, '', '/search?query=jane+doe#x');
    try {
      reportError({ logger: 'test', msg: 'm' });
    } finally {
      window.history.replaceState(null, '', before);
    }
    expect((sentBodies()[0].data as { url: string }).url).toBe('/search');
  });

  it('sends the same message at most once a minute', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
    reportError({ logger: 'a', msg: 'same' });
    reportError({ logger: 'b', msg: 'same' });
    reportError({ logger: 'a', msg: 'other' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + REPEAT_INTERVAL_MS - 1);
    reportError({ logger: 'a', msg: 'same' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 1);
    reportError({ logger: 'a', msg: 'same' });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('never throws when the report fails', async () => {
    fetchSpy.mockImplementation(() => {
      throw new TypeError('NetworkError');
    });
    expect(() => reportError({ logger: 't', msg: 'sync throw' })).not.toThrow();

    fetchSpy.mockRejectedValue(new TypeError('NetworkError'));
    expect(() => reportError({ logger: 't', msg: 'rejects' })).not.toThrow();

    fetchSpy.mockReturnValue(undefined);
    expect(() => reportError({ logger: 't', msg: 'no promise' })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('keeps the body under the 16 KiB limit', () => {
    reportError({ logger: 't', msg: 'x'.repeat(50_000), exc: 'y'.repeat(50_000) });
    const [, init] = fetchSpy.mock.calls[0];
    const size = new TextEncoder().encode((init as RequestInit).body as string).length;
    expect(size).toBeLessThan(16 * 1024);
  });

  it('replaces anything that looks like a secret', () => {
    reportError({
      logger: 't',
      msg: 'failed with api_key=abc123def456 and Bearer eyJhbGciOiJIUzI1NiJ9.payload',
      exc: 'Error: token: "s3cr3t-value"\n at f',
    });
    const body = sentBodies()[0];
    expect(body.msg).toBe('failed with api_key=<secret> and Bearer <secret>');
    expect(body.exc).toBe('Error: token: <secret>\n at f');
    expect(
      redactSecrets('key sk-ant-api03-AbCdEfGhIjKlMnOpQrSt and EZAK0123456789abcdef0123456789')
    ).toBe('key <secret> and <secret>');
    expect(redactSecrets('x 3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a y')).toBe('x <secret> y');
    // Codes, ISBNs and plain words stay.
    expect(redactSecrets('TEX-00012345-1 9780140449136 Cannot read key of undefined')).toBe(
      'TEX-00012345-1 9780140449136 Cannot read key of undefined'
    );
  });

  it('takes secrets out of every string sent, however deep in data', () => {
    reportError({
      logger: 't',
      msg: 'login failed: password: "correct horse battery staple" for TEX-00012345-1',
      data: {
        source: 'https://x/app.js?token=abc123def456:1:2',
        nested: { list: ['Authorization: Bearer abcdefgh12345678'] },
        name: 'JANE DOE, 123 Main St',
      },
    });
    const body = sentBodies()[0];
    expect(body.msg).toBe('login failed: password: <secret> for TEX-00012345-1');
    expect(body.data).toEqual({
      source: 'https://x/app.js?token=<secret>',
      nested: { list: ['Authorization: <secret> <secret>'] },
      name: 'JANE DOE, 123 Main St',
      url: window.location.pathname,
    });
  });

  it('replaces whole any value under a field named for a credential', () => {
    reportError({
      logger: 't',
      msg: 'm',
      data: {
        password: 'hunter2',
        nested: { client_secret: 's', 'x-api-key': 1234, accessToken: ['a', 'b'] },
        auth: { user: 'u', pass: 'p' },
        sessionId: 'abc',
        author: 'Fyodor Dostoyevsky',
        operation: 'api.books.get',
      },
    });
    expect(sentBodies()[0].data).toEqual({
      password: '<secret>',
      nested: { client_secret: '<secret>', 'x-api-key': '<secret>', accessToken: '<secret>' },
      auth: '<secret>',
      sessionId: '<secret>',
      author: 'Fyodor Dostoyevsky',
      operation: 'api.books.get',
      url: window.location.pathname,
    });
    expect(credentialKey('api_key')).toBe(true);
    expect(credentialKey('apiKey')).toBe(true);
    expect(credentialKey('authorName')).toBe(false);
    expect(credentialKey('status')).toBe(false);
  });

  it('takes a quoted value with escaped quotes whole, also inside JSON text', () => {
    expect(redactSecrets('password: "a\\"b c" tail')).toBe('password: <secret> tail');
    expect(redactSecrets(JSON.stringify({ detail: { password: 'a"b c' } }))).toBe(
      '{"detail":{"password":<secret>}}'
    );
    expect(redactSecrets(JSON.stringify(JSON.stringify({ password: 'a"b c d' })))).toBe(
      '"{\\"password\\":<secret>}"'
    );
  });

  it('replaces a credential value whole, any :digits tail included', () => {
    expect(redactSecrets('lookup failed: token=example:123:456 later')).toBe(
      'lookup failed: token=<secret> later'
    );
    expect(redactSecrets('password=abc:1')).toBe('password=<secret>');
    // A line that looks like a stack frame is no exception.
    expect(redactSecrets('    at token=example:123:456')).toBe('    at token=<secret>');
    // A frame whose URL carries a credential loses its :line:col.
    expect(
      redactSecrets(
        '    at f (https://x/app.js?api_key=abc123:10:20)\nf@https://x/a.js?token=zz9:3:4'
      )
    ).toBe('    at f (https://x/app.js?api_key=<secret>)\nf@https://x/a.js?token=<secret>');
  });

  it('keeps the next stack frame after a key at the end of a line', () => {
    expect(redactSecrets('Error: missing cookie:\n    at renderRows (https://x/app.js:1:2)')).toBe(
      'Error: missing cookie:\n    at renderRows (https://x/app.js:1:2)'
    );
    expect(redactSecrets('GET https://hc-ping.com/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b')).toBe(
      'GET https://hc-ping.com/<secret>'
    );
  });

  it('scrubs a long hostile line quickly', () => {
    for (const unit of ['at (', 'a(', 'password=\\"', 'x']) {
      const line = unit.repeat(Math.ceil((16 * 1024) / unit.length));
      const start = performance.now();
      redactSecrets(line);
      expect(performance.now() - start, unit).toBeLessThan(50);
    }
  });

  it('never cuts a character in two, so the body stays valid for the server', async () => {
    // An emoji (a surrogate pair) straddling each limit: detail's 300, msg's 1000.
    const detail = `${'d'.repeat(299)}📦 more`;
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const error = await apiGet('/units', 'api.units.list').catch((e: unknown) => e);
    reportQueryError('query', error);
    reportError({
      logger: 't',
      msg: `${'m'.repeat(999)}📦 tail`,
      data: { odd: 'lone \uD83D here' },
    });

    const raw = fetchSpy.mock.calls
      .filter(([url]) => url === '/api/client-errors')
      .map(([, init]) => (init as RequestInit).body as string);
    expect(raw).toHaveLength(2);
    for (const text of raw) {
      expect(text).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
      expect(JSON.stringify(JSON.parse(text))).toBe(text);
    }
    const [first, second] = raw.map((text) => JSON.parse(text));
    expect(first.data.detail).toBe(`${'d'.repeat(299)}…`);
    expect(second.msg).toBe(`${'m'.repeat(999)}…`);
    expect(second.data.odd).toBe('lone \uFFFD here');
    expect(truncate('ab📦', 3)).toBe('ab…');
    expect(truncate('ab📦', 4)).toBe('ab📦');
  });

  it('describes an error whose own getters throw', () => {
    const error = new Error('fine');
    Object.defineProperty(error, 'stack', {
      get() {
        throw new Error('stack getter');
      },
    });
    expect(describeError(error)).toEqual({ msg: 'Error: fine' });
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('message getter');
      },
    });
    expect(() => describeError(hostile)).not.toThrow();
    const odd = {
      toString() {
        throw new Error('toString');
      },
    };
    expect(describeError(odd)).toEqual({ msg: 'Non-Error thrown' });
  });

  describe('React Query errors', () => {
    it('reports 5xx answers and parse failures only', () => {
      expect(shouldReportQueryError(new ApiError(500, 'Internal Server Error'))).toBe(true);
      expect(shouldReportQueryError(new ApiError(503, 'Database unavailable'))).toBe(true);
      expect(shouldReportQueryError(new SyntaxError('JSON.parse: unexpected character'))).toBe(
        true
      );
      expect(shouldReportQueryError(new ApiError(404, 'Not Found'))).toBe(false);
      expect(shouldReportQueryError(new ApiError(422, '[]'))).toBe(false);
      expect(shouldReportQueryError(new TypeError('NetworkError when attempting to fetch'))).toBe(
        false
      );
    });

    it('sends the status with a 5xx', () => {
      reportQueryError('mutation', new ApiError(500, 'Internal Server Error'));
      reportQueryError('query', new ApiError(404, 'Not Found'));
      expect(sentBodies()).toEqual([
        expect.objectContaining({
          logger: 'react-query.mutation',
          msg: 'API request failed with 500',
          data: { status: 500, url: window.location.pathname },
        }),
      ]);
    });

    it('reports a failed call under its operation, with a fixed message', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: 'Database is locked for TEX-00012345-1. token=abc123def' }),
          {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );
      const error = await apiPost(
        '/requests/TEX-00012345-1/items',
        { title: 'typed by a volunteer' },
        'api.items.create'
      ).catch((e: unknown) => e);
      reportQueryError('mutation', error);

      const body = sentBodies()[0];
      expect(body).toMatchObject({
        logger: 'api.items.create',
        msg: 'POST /api/requests/:id/items failed with 503',
        data: {
          status: 503,
          operation: 'api.items.create',
          detail: 'Database is locked for TEX-00012345-1. token=<secret>',
          hook: 'react-query.mutation',
          url: window.location.pathname,
        },
      });
      // exc keeps the frames, not the server's text a second time.
      expect(body.exc).toMatch(/^ApiError: POST \/api\/requests\/:id\/items failed with 503\n/);
      expect(body.exc).not.toContain('Database is locked');
      expect(JSON.stringify(body)).not.toContain('typed by a volunteer');
    });

    it('leaves out an error page that is not JSON, and cuts a long detail short', async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response('<html><body>502 Bad Gateway: upstream 10.0.0.5</body></html>', {
          status: 502,
        })
      );
      const proxied = await apiGet('/units', 'api.units.list').catch((e: unknown) => e);
      reportQueryError('query', proxied);
      const body = sentBodies()[0];
      expect(body).toMatchObject({
        logger: 'api.units.list',
        msg: 'GET /api/units failed with 502',
      });
      expect(body.data).toEqual({
        status: 502,
        operation: 'api.units.list',
        hook: 'react-query.query',
        url: window.location.pathname,
      });
      expect(JSON.stringify(body)).not.toContain('Bad Gateway');

      reportQueryError(
        'query',
        new ApiError(
          500,
          'x',
          { detail: 'y'.repeat(5000) },
          {
            method: 'GET',
            route: '/units',
            operation: 'api.units.get',
          }
        )
      );
      const detail = (sentBodies()[1].data as { detail: string }).detail;
      expect(detail.length).toBeLessThanOrEqual(301);
    });

    it('names the call when an answer does not parse', async () => {
      fetchSpy.mockResolvedValueOnce(new Response('<html>not json</html>', { status: 200 }));
      const error = await apiGet('/requests/TEX-00012345-1', 'api.packages.get').catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(SyntaxError);
      reportQueryError('query', error);
      expect(sentBodies()[0]).toMatchObject({
        logger: 'api.packages.get',
        msg: 'GET /api/requests/:id: unreadable answer (200)',
        data: { status: 200, operation: 'api.packages.get' },
      });
    });

    it('reports a caught 5xx under the operation it is given', () => {
      reportUnexpectedError('RequestList.print', new ApiError(500, 'boom'), 'api.labels.download');
      reportUnexpectedError('RequestList.print', new ApiError(404, 'gone'), 'api.labels.download');
      reportUnexpectedError('RequestList.print', new TypeError('NetworkError'), 'x');
      expect(sentBodies()).toEqual([
        expect.objectContaining({
          logger: 'api.labels.download',
          data: {
            status: 500,
            operation: 'api.labels.download',
            hook: 'RequestList.print',
            url: window.location.pathname,
          },
        }),
      ]);
    });

    it('is wired into the app query client', async () => {
      const client = createQueryClient();
      await client
        .fetchQuery({
          queryKey: ['t500'],
          queryFn: () => Promise.reject(new ApiError(500, 'Internal Server Error')),
          retry: false,
        })
        .catch(() => {});
      await client
        .fetchQuery({
          queryKey: ['t404'],
          queryFn: () => Promise.reject(new ApiError(404, 'Not Found')),
          retry: false,
        })
        .catch(() => {});
      await client
        .getMutationCache()
        .build(client, {
          mutationFn: () => Promise.reject(new SyntaxError('bad json')),
        })
        .execute(undefined)
        .catch(() => {});
      expect(sentBodies().map((body) => body.logger)).toEqual([
        'react-query.query',
        'react-query.mutation',
      ]);
    });
  });

  describe('global handlers', () => {
    it('reports uncaught errors and unhandled rejections, and can be removed', () => {
      const target = new EventTarget() as unknown as Window;
      const uninstall = installErrorReporting(target);

      const error = new Error('uncaught');
      target.dispatchEvent(
        new ErrorEvent('error', {
          error,
          message: 'Uncaught Error: uncaught',
          filename: 'https://x/app.js?token=abc#top',
          lineno: 3,
          colno: 4,
        })
      );
      const reason = new Error('rejected');
      const rejection = new Event('unhandledrejection') as PromiseRejectionEvent;
      Object.defineProperty(rejection, 'reason', { value: reason });
      target.dispatchEvent(rejection);
      // A cross-origin script error has nothing to report.
      target.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));

      // The script's query string is left out, its line and column kept.
      expect((sentBodies()[0].data as { source: string }).source).toBe('https://x/app.js:3:4');
      expect(sentBodies().map((body) => [body.logger, body.msg])).toEqual([
        ['window.onerror', 'Error: uncaught'],
        ['unhandledrejection', 'Error: rejected'],
      ]);

      uninstall();
      target.dispatchEvent(new ErrorEvent('error', { error: new Error('after') }));
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });
});

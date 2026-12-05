import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RequestList } from './RequestList';
import { WRITE_DEADLINE_MS } from '@/lib/api/client';
import { resetErrorReporting } from '@/lib/errorReporting';
import { createQueryClient } from '@/lib/queryClient';
import * as serverConfigApi from '@/lib/api/serverConfig';
import type { Request } from '@/types';

// A write sent but never answered (a stalled connection) ends at its
// deadline, shortened here, through the real API client and a fake fetch.
vi.mock('@/lib/api/serverConfig');
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const filled: Request = {
  index: 1,
  code: 'TEX-12345-1',
  date_postmarked: '2024-12-20',
  date_processed: '2024-12-21',
  action: 'Filled',
};

const tossed: Request = { ...filled, index: 2, code: 'TEX-12345-2', action: 'Tossed' };

const realFetch = window.fetch;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
let sent: { method: string; path: string }[];
let stalled: string;
let loads: number;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The inmate page's list, from the inmate query a failed write reloads. */
async function renderInmate(request: Request) {
  loads = 0;
  function InmateRequests() {
    const { data } = useQuery({
      queryKey: ['inmates', 'Texas', 12345],
      queryFn: () => {
        loads += 1;
        return { requests: [request] };
      },
    });
    return data ? (
      <RequestList requests={data.requests} jurisdiction="Texas" inmateId={12345} />
    ) : null;
  }
  // The app's own query client, whose error handler reports what
  // `shouldReportQueryError` takes.
  await render(
    <QueryClientProvider client={createQueryClient()}>
      <InmateRequests />
    </QueryClientProvider>
  );
}

describe('a request write that is never answered', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(serverConfigApi.getServerConfig).mockResolvedValue({ timezone: 'America/Chicago' });
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(100));
    sent = [];
    resetErrorReporting();
    window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(input);
      sent.push({ method, path });
      if (method === stalled) {
        // Never answers; only its signal ends it, as fetch does.
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
      }
      if (method === 'GET')
        return json({ request: { ...filled, contents_revision: 0 }, items: [] });
      return new Response(null, { status: 500 });
    }) as typeof fetch;
  });

  afterEach(() => {
    window.fetch = realFetch;
    vi.mocked(console.error).mockRestore();
    vi.mocked(AbortSignal.timeout).mockRestore();
  });

  it('ends a delete as unconfirmed, reloads, and lets the dialog close', async () => {
    stalled = 'DELETE';
    await renderInmate(filled);
    await page.getByRole('button', { name: 'Delete request' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect
      .element(page.getByText("The delete couldn't be confirmed.", { exact: false }))
      .toBeInTheDocument();
    expect(AbortSignal.timeout).toHaveBeenCalledWith(WRITE_DEADLINE_MS);
    await expect.poll(() => loads).toBe(2);
    // Like a network failure, not reported as an unexpected server error.
    expect(sent.filter(({ path }) => path.endsWith('/client-errors'))).toEqual([]);
    await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  });

  it('ends an edit as unconfirmed, reloads, and lets the dialog close', async () => {
    stalled = 'PUT';
    await renderInmate(filled);
    await page.getByRole('button', { name: 'Edit request' }).click();
    await page.getByRole('radio', { name: 'Tossed' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect
      .element(page.getByText("The save couldn't be confirmed.", { exact: false }))
      .toBeInTheDocument();
    expect(AbortSignal.timeout).toHaveBeenCalledWith(WRITE_DEADLINE_MS);
    await expect.poll(() => loads).toBe(2);
    // Like a network failure, not reported as an unexpected server error.
    expect(sent.filter(({ path }) => path.endsWith('/client-errors'))).toEqual([]);
    await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
  });

  it("ends an edit's warning check as failed, with nothing saved", async () => {
    stalled = 'POST';
    await renderInmate(tossed);
    await page.getByRole('button', { name: 'Edit request' }).click();
    await page.getByRole('radio', { name: 'Filled' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect
      .element(page.getByText('The request could not be saved. Try again.'))
      .toBeInTheDocument();
    expect(AbortSignal.timeout).toHaveBeenCalledWith(WRITE_DEADLINE_MS);
    expect(sent.map(({ method }) => method)).not.toContain('PUT');
    await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });
});

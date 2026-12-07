import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { onlineManager, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { QueryWrapper, createTestQueryClient } from '@/test/utils';
import { toast } from 'sonner';
import { RequestList, LabelPdfNotice } from './RequestList';
import { printRequestLabel } from '@/hooks';
import { deleteRequest } from '@/lib/api/requests';
import { getPackage } from '@/lib/api/packages';
import { ApiError } from '@/lib/api/client';
import { resetErrorReporting } from '@/lib/errorReporting';
import type { Package, PackageItem, Request } from '@/types';

vi.mock('@/lib/api/requests');
vi.mock('@/lib/api/packages');
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));
vi.mock('@/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks')>()),
  printRequestLabel: vi.fn(),
}));

const mockRequests: Request[] = [
  {
    index: 1,
    code: 'TEX-12345-1',
    date_postmarked: '2024-12-20',
    date_processed: '2024-12-21',
    action: 'Filled',
  },
  {
    index: 2,
    code: 'TEX-12345-2',
    date_postmarked: '2024-12-22',
    date_processed: '2024-12-23',
    action: 'Tossed',
  },
  {
    index: 3,
    code: 'TEX-12345-3',
    date_postmarked: '2024-12-18',
    date_processed: '2024-12-19',
    action: 'Filled',
  },
];

function book(id: number, title: string, overrides: Partial<PackageItem> = {}): PackageItem {
  return {
    id,
    isbn: null,
    title,
    author: 'Some Author',
    source: 'manual',
    revision: 0,
    registered_at: null,
    confirmation_number: null,
    created_at: '2026-11-05T10:00:00Z',
    updated_at: '2026-11-05T10:00:00Z',
    ...overrides,
  };
}

function packageWith(items: PackageItem[], contentsRevision = items.length): Package {
  return {
    request: { ...mockRequests[0], contents_revision: contentsRevision },
    items,
    warnings: {},
  } as unknown as Package;
}

async function openDeleteDialog() {
  await render(
    <QueryWrapper>
      <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
    </QueryWrapper>
  );
  await page.getByRole('button', { name: /delete request/i }).click();
}

describe('RequestList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPackage).mockResolvedValue(packageWith([]));
  });

  it('should display "No requests yet" when list is empty', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={[]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const noRequests = page.getByText(/no requests yet/i);
    await expect.element(noRequests).toBeInTheDocument();
  });

  it('should display the action for each request', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={mockRequests} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const filledBadges = page.getByText('Filled');
    const filled = await filledBadges.all();
    expect(filled.length).toBe(2);

    const tossedBadge = page.getByText('Tossed');
    await expect.element(tossedBadge).toBeInTheDocument();
  });

  it('should display request count in title', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={mockRequests} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const title = page.getByText(/requests \(3\)/i);
    await expect.element(title).toBeInTheDocument();
  });

  it('should sort requests by postmark date (newest first)', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={mockRequests} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    // Requests should be sorted: Dec 22 > Dec 20 > Dec 18
    const postmarks = page.getByText(/^2024-12-\d\d$/);
    await expect.element(postmarks.first()).toBeInTheDocument();
    const cells = postmarks.elements().map((el) => el.textContent);
    expect(cells).toEqual(['2024-12-22', '2024-12-20', '2024-12-18']);
  });

  it('should display postmark date and processed date tooltip', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const postmarked = page.getByText('2024-12-20');
    await expect.element(postmarked).toBeInTheDocument();

    const row = page.getByRole('row', { name: /2024-12-20/ });
    await expect.element(row).toHaveAttribute('title', 'Processed 2024-12-21');
  });

  it('should show print and delete buttons for filled requests', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={mockRequests} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    // Only filled requests should have print buttons (2 out of 3 requests)
    const printButtons = page.getByRole('button', { name: /print request label/i });
    const prints = await printButtons.all();
    expect(prints.length).toBe(2);
    await expect.element(prints[0]).toHaveAttribute('aria-label', 'Print request label');

    // All requests should have delete buttons
    const deleteButtons = page.getByRole('button', { name: /delete request/i });
    const deletes = await deleteButtons.all();
    expect(deletes.length).toBe(3);
    await expect.element(deletes[0]).toHaveAttribute('aria-label', 'Delete request');
  });

  it('should confirm a label sent to the print server', async () => {
    vi.mocked(printRequestLabel).mockResolvedValue({ method: 'print-server' });
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    await page.getByRole('button', { name: /print request label/i }).click();

    await expect.poll(() => vi.mocked(toast.success).mock.calls.length).toBe(1);
    expect(printRequestLabel).toHaveBeenCalledWith('TEX-12345-1');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('reports a label download that failed on the server, and not a missing one', async () => {
    const realFetch = window.fetch;
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    window.fetch = fetchSpy;
    resetErrorReporting();
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = {
      method: 'GET',
      route: '/requests/:id/label',
      operation: 'api.labels.download',
    };
    try {
      await render(
        <QueryWrapper>
          <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
        </QueryWrapper>
      );
      const failed = Object.assign(
        new ApiError(500, 'Label generation failed', undefined, request),
        {
          name: 'Error',
        }
      );
      vi.mocked(printRequestLabel).mockRejectedValueOnce(failed);
      await page.getByRole('button', { name: /print request label/i }).click();
      await expect.poll(() => vi.mocked(toast.error).mock.calls.length).toBe(1);
      expect(toast.error).toHaveBeenCalledWith(
        'Failed to print label: Error: Label generation failed'
      );

      vi.mocked(printRequestLabel).mockRejectedValueOnce(
        new ApiError(404, 'Not found', undefined, request)
      );
      await page.getByRole('button', { name: /print request label/i }).click();
      await expect.poll(() => vi.mocked(toast.error).mock.calls.length).toBe(2);

      const reports = fetchSpy.mock.calls
        .filter(([url]) => url === '/api/client-errors')
        .map(([, init]) => JSON.parse(init.body));
      expect(reports).toEqual([
        expect.objectContaining({
          logger: 'api.labels.download',
          msg: 'GET /api/requests/:id/label failed with 500',
          data: {
            status: 500,
            operation: 'api.labels.download',
            hook: 'RequestList.print',
            url: window.location.pathname,
          },
        }),
      ]);
    } finally {
      window.fetch = realFetch;
      consoleSpy.mockRestore();
    }
  });

  it('should offer the label PDF as a link when the print server fails', async () => {
    const openSpy = vi.spyOn(window, 'open');
    vi.mocked(printRequestLabel).mockResolvedValue({
      method: 'browser',
      printServerError: 'Print server is unreachable',
      pdfUrl: '/api/requests/TEX-12345-1/label.pdf',
    });
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    await page.getByRole('button', { name: /print request label/i }).click();

    await expect.poll(() => vi.mocked(toast.warning).mock.calls.length).toBe(1);
    const [title, options] = vi.mocked(toast.warning).mock.calls[0];
    expect(title).toBe('Print server unavailable');
    expect(options).toMatchObject({ duration: Infinity, closeButton: true });
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('should render the label PDF notice as a new-tab link', async () => {
    await render(
      <LabelPdfNotice
        pdfUrl="/api/requests/TEX-12345-1/label.pdf"
        printServerError="Print server is unreachable"
      />
    );

    await expect.element(page.getByText('Print server is unreachable')).toBeInTheDocument();
    const link = page.getByRole('link', { name: 'Open label PDF' });
    await expect.element(link).toHaveAttribute('href', '/api/requests/TEX-12345-1/label.pdf');
    await expect.element(link).toHaveAttribute('target', '_blank');
    await expect.element(link).toHaveAttribute('rel', 'noopener');
  });

  it('should delete a request by its code after confirmation', async () => {
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    await page.getByRole('button', { name: /delete request/i }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect.poll(() => vi.mocked(toast.success).mock.calls.length).toBe(1);
    // With the revision of the (empty) package shown.
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-1', 0);
  });

  it('lists the books and deletes them with the request', async () => {
    vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune'), book(2, 'Emma')], 5));
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await openDeleteDialog();

    await expect
      .element(page.getByText("This request's package has 2 books recorded.", { exact: false }))
      .toBeInTheDocument();
    await expect.element(page.getByText('“Dune” by Some Author')).toBeInTheDocument();
    await expect.element(page.getByText('“Emma” by Some Author')).toBeInTheDocument();
    await page.getByRole('button', { name: 'Delete request and 2 books' }).click();

    await expect.poll(() => vi.mocked(toast.success).mock.calls.length).toBe(1);
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-1', 5);
    expect(toast.success).toHaveBeenCalledWith('Request and its 2 books deleted');
  });

  it('refuses a request with a book registered on the portal', async () => {
    vi.mocked(getPackage).mockResolvedValue(
      packageWith([book(1, 'Dune', { registered_at: '2026-11-05T12:00:00Z' })])
    );
    await openDeleteDialog();

    await expect
      .element(page.getByText('1 book is already registered on the TDCJ portal', { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole('button', { name: 'Delete request and 1 book' }))
      .toBeDisabled();
  });

  describe("one request's delete and another's confirmation", () => {
    const [A, , B] = mockRequests; // postmarked 2024-12-20 and 2024-12-18
    const detail = "The package's books changed since they were shown; check them and try again.";

    /** The list, re-rendered with other requests on one query client. */
    async function renderLists(requests: Request[]) {
      const client = createTestQueryClient();
      function List({ shown }: { shown: Request[] }) {
        return (
          <QueryClientProvider client={client}>
            <RequestList requests={shown} jurisdiction="Texas" inmateId={12345} />
          </QueryClientProvider>
        );
      }
      const screen = await render(<List shown={requests} />);
      return (shown: Request[]) => screen.rerender(<List shown={shown} />);
    }

    /** A row's Delete button, found even behind an open dialog. */
    function rowDelete(postmark: string): HTMLButtonElement {
      const row = [...document.querySelectorAll('tr')].find((tr) =>
        tr.textContent?.includes(postmark)
      );
      return row!.querySelector<HTMLButtonElement>('button[aria-label="Delete request"]')!;
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it("never shows A's books for B, nor sends B's code with A's revision", async () => {
      let refuseA: (error: unknown) => void = () => {};
      vi.mocked(deleteRequest).mockImplementation((code) =>
        code === A.code
          ? new Promise<void>((_, reject) => {
              refuseA = reject;
            })
          : Promise.resolve()
      );
      let answerReloadOfA: (pkg: Package) => void = () => {};
      let loadsOfA = 0;
      vi.mocked(getPackage).mockImplementation((code) => {
        if (code !== A.code) return Promise.resolve(packageWith([book(3, 'Moby Dick')], 2));
        loadsOfA += 1;
        if (loadsOfA === 1) return Promise.resolve(packageWith([book(1, 'Dune')], 1));
        return new Promise<Package>((resolve) => {
          answerReloadOfA = resolve;
        });
      });
      const showList = await renderLists([A, B]);
      rowDelete('2024-12-20').click();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.element(page.getByRole('button', { name: 'Deleting...' })).toBeInTheDocument();

      // A stale inmate answer without A, while its DELETE is in flight.
      await showList([B]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      // A's confirmation is held, and B's delete can't be opened.
      await expect.element(page.getByRole('dialog', { name: 'Delete Request' })).toBeVisible();
      expect(rowDelete('2024-12-18').disabled).toBe(true);
      rowDelete('2024-12-18').click();

      // A's DELETE is refused late (a book was added there), and the reload
      // of A's books answers after it.
      refuseA(new ApiError(409, detail, { detail }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      answerReloadOfA(packageWith([book(1, 'Dune'), book(2, 'Emma')], 2));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await page.getByText(/Dune|Emma/).query()).toBeNull();

      // B's own confirmation shows B's books and sends B's revision.
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      rowDelete('2024-12-18').click();
      await expect.element(page.getByText('“Moby Dick” by Some Author')).toBeInTheDocument();
      expect(await page.getByText(/Dune|Emma/).query()).toBeNull();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(2);
      expect(vi.mocked(deleteRequest).mock.calls).toEqual([
        [A.code, 1],
        [B.code, 2],
      ]);
    });
  });

  it("shows B's confirmation none of A's books when A's load answers after B opened", async () => {
    const [A, , B] = mockRequests;
    let answerA: (pkg: Package) => void = () => {};
    let answerB: (pkg: Package) => void = () => {};
    vi.mocked(getPackage).mockImplementation(
      (code) =>
        new Promise<Package>((resolve) => {
          if (code === A.code) answerA = resolve;
          else answerB = resolve;
        })
    );
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await render(
      <QueryWrapper>
        <RequestList requests={[A, B]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );
    const deletes = await page.getByRole('button', { name: 'Delete request' }).all();
    await deletes[0].click(); // A, postmarked later, is first
    await page.getByRole('button', { name: /cancel/i }).click();
    await deletes[1].click();

    answerA(packageWith([book(1, 'Dune')], 1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(page.getByText("Checking the package's books...")).toBeInTheDocument();
    expect(await page.getByText(/Dune/).query()).toBeNull();

    answerB(packageWith([book(3, 'Moby Dick')], 2));
    await expect.element(page.getByText('“Moby Dick” by Some Author')).toBeInTheDocument();
    expect(await page.getByText(/Dune/).query()).toBeNull();
    await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
    await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(1);
    expect(deleteRequest).toHaveBeenCalledWith(B.code, 2);
  });

  describe('a delete answered after its list went away (another inmate)', () => {
    const other: Request = { ...mockRequests[0], code: 'TEX-67890-1' };

    /** Confirm A's delete, answered by `settle` once the list was replaced. */
    async function deleteThenMoveOn(settle: () => void) {
      const client = createTestQueryClient();
      function List({ inmate, shown }: { inmate: string; shown: Request[] }) {
        return (
          <QueryClientProvider client={client}>
            <RequestList key={inmate} requests={shown} jurisdiction="Texas" inmateId={12345} />
          </QueryClientProvider>
        );
      }
      const screen = await render(<List inmate="12345" shown={[mockRequests[0]]} />);
      await page.getByRole('button', { name: /delete request/i }).click();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.element(page.getByRole('button', { name: 'Deleting...' })).toBeInTheDocument();
      await screen.rerender(<List inmate="67890" shown={[other]} />);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      settle();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    let finish: (error?: unknown) => void;

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune')], 1));
      vi.mocked(deleteRequest).mockReturnValue(
        new Promise<void>((resolve, reject) => {
          finish = (error) => (error === undefined ? resolve() : reject(error));
        })
      );
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it("says a refusal in a toast and doesn't reload the books or open a dialog", async () => {
      const detail = "The package's books changed since they were shown; check them and try again.";
      await deleteThenMoveOn(() => finish(new ApiError(409, detail, { detail })));

      expect(getPackage).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(detail);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    });

    it('says a success in a toast, and opens no dialog', async () => {
      await deleteThenMoveOn(() => finish());

      expect(toast.success).toHaveBeenCalledWith('Request and its 1 book deleted');
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('a refusal when a reload drops the row', () => {
    const detail = "The package's books changed since they were shown; check them and try again.";

    /** Open the list's delete confirmation; returns a function that replaces the list's requests. */
    async function openWithRow() {
      const client = createTestQueryClient();
      function List({ shown }: { shown: Request[] }) {
        return (
          <QueryClientProvider client={client}>
            <RequestList requests={shown} jurisdiction="Texas" inmateId={12345} />
          </QueryClientProvider>
        );
      }
      const screen = await render(<List shown={[mockRequests[0]]} />);
      await page.getByRole('button', { name: /delete request/i }).click();
      await expect
        .element(page.getByRole('button', { name: 'Delete request and 1 book' }))
        .toBeEnabled();
      return (shown: Request[]) => screen.rerender(<List shown={shown} />);
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune')], 1));
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it('says it in a toast when the row went while the DELETE was in flight', async () => {
      const refusal = new ApiError(409, detail, { detail });
      let refuse: () => void = () => {};
      vi.mocked(deleteRequest).mockReturnValue(
        new Promise<void>((_, reject) => {
          refuse = () => reject(refusal);
        })
      );
      const show = await openWithRow();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.element(page.getByRole('button', { name: 'Deleting...' })).toBeInTheDocument();

      // A stale reload drops the row; the dialog waits for the answer.
      await show([]);
      await expect.element(page.getByRole('dialog', { name: 'Delete Request' })).toBeVisible();
      refuse();

      await expect.poll(() => vi.mocked(toast.error).mock.calls).toEqual([[detail]]);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      // Rule 1 of docs/error-reporting.md: the refusal the volunteer sees is logged.
      expect(console.error).toHaveBeenCalledWith('Failed to delete request:', refusal);
    });

    it('says it in a toast when the row goes while the dialog shows it', async () => {
      const refusal = new ApiError(409, detail, { detail });
      vi.mocked(deleteRequest).mockRejectedValue(refusal);
      const show = await openWithRow();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.element(page.getByText(detail)).toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith('Failed to delete request:', refusal);

      await show([]);

      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(detail);
    });

    it("doesn't say it again once the volunteer has closed the dialog", async () => {
      vi.mocked(deleteRequest).mockRejectedValue(new ApiError(409, detail, { detail }));
      const show = await openWithRow();
      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.element(page.getByText(detail)).toBeInTheDocument();
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

      await show([]);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('while the delete is in flight', () => {
    const dismissals: [string, () => Promise<unknown>][] = [
      ['Escape', () => userEvent.keyboard('{Escape}')],
      ['the X', () => page.getByRole('button', { name: 'Close' }).click()],
      [
        'a click outside',
        async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
      ],
    ];

    /** Confirm a delete whose answer comes when the test calls `answer`. */
    async function confirmDeferred() {
      let answer: (error?: unknown) => void = () => {};
      vi.mocked(deleteRequest).mockReturnValue(
        new Promise<void>((resolve, reject) => {
          answer = (error) => (error === undefined ? resolve() : reject(error));
        })
      );
      vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune')], 4));
      await openDeleteDialog();
      const confirm = page.getByRole('button', { name: 'Delete request and 1 book' });
      await expect.element(confirm).toBeEnabled();
      // Twice before any render: only one DELETE goes.
      const button = confirm.element() as HTMLElement;
      button.click();
      button.click();
      await expect.element(page.getByRole('button', { name: 'Deleting...' })).toBeInTheDocument();
      return (error?: unknown) => answer(error);
    }

    it("can't be dismissed or sent again until the DELETE answers", async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const answer = await confirmDeferred();

        await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        for (const [, dismiss] of dismissals) await dismiss();
        await new Promise((resolve) => setTimeout(resolve, 200));
        await expect.element(page.getByRole('dialog', { name: 'Delete Request' })).toBeVisible();
        expect(deleteRequest).toHaveBeenCalledTimes(1);

        const detail =
          "The package's books changed since they were shown; check them and try again.";
        answer(new ApiError(409, detail, { detail }));
        await expect.element(page.getByText(detail)).toBeInTheDocument();
        await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
        await userEvent.keyboard('{Escape}');
        await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it('closes once the DELETE succeeds, not before', async () => {
      const answer = await confirmDeferred();
      await userEvent.keyboard('{Escape}');
      await expect.element(page.getByRole('dialog', { name: 'Delete Request' })).toBeVisible();

      answer();
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      expect(toast.success).toHaveBeenCalledWith('Request and its 1 book deleted');
    });
  });

  describe('during the closing animation', () => {
    // The tests load no stylesheet, so the dialog has no exit animation and
    // unmounts at once. This keeps a closed dialog mounted (Radix waits for
    // its animation to end), with the focus where it was, as the app's own
    // fade-out does for 200 ms.
    let style: HTMLStyleElement;

    beforeEach(() => {
      style = document.createElement('style');
      style.textContent = `
        @keyframes hold-closing { from { opacity: 1; } to { opacity: 1; } }
        [data-slot='dialog-content'][data-state='closed'] { animation: hold-closing 2s; }
      `;
      document.head.append(style);
    });

    afterEach(() => {
      style.remove();
    });

    it('ignores Enter on Delete after Escape', async () => {
      vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune'), book(2, 'Emma')]));
      vi.mocked(deleteRequest).mockResolvedValue(undefined);
      await openDeleteDialog();
      const confirm = page.getByRole('button', { name: 'Delete request and 2 books' });
      await expect.element(confirm).toBeEnabled();
      (confirm.element() as HTMLElement).focus();

      await userEvent.keyboard('{Escape}');
      // Still mounted, closing, and Delete still has the focus.
      const closing = document.querySelector("[data-slot='dialog-content']");
      expect(closing?.getAttribute('data-state')).toBe('closed');
      expect(document.activeElement?.textContent).toBe('Delete request and 2 books');
      await userEvent.keyboard('{Enter}');
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(deleteRequest).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('shows a 404 only in its toast, not in the closing dialog', async () => {
      vi.mocked(deleteRequest).mockRejectedValue(
        new ApiError(404, 'Request not found.', { detail: 'Request not found.' })
      );
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await openDeleteDialog();
        await page.getByRole('button', { name: 'Delete', exact: true }).click();

        await expect.poll(() => vi.mocked(toast.error).mock.calls.length).toBe(1);
        const closing = document.querySelector("[data-slot='dialog-content']");
        expect(closing?.getAttribute('data-state')).toBe('closed');
        expect(closing?.textContent).not.toContain('Request not found.');
      } finally {
        consoleSpy.mockRestore();
      }
    });
  });

  it("shows the server's reason when the delete is refused, and the books as they are now", async () => {
    // A book was added at another station after the dialog loaded.
    vi.mocked(getPackage)
      .mockResolvedValueOnce(packageWith([book(1, 'Dune')], 1))
      .mockResolvedValueOnce(packageWith([book(1, 'Dune'), book(2, 'Emma')], 2));
    const detail = "The package's books changed since they were shown; check them and try again.";
    vi.mocked(deleteRequest)
      .mockRejectedValueOnce(new ApiError(409, detail, { detail }))
      .mockResolvedValueOnce(undefined);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await openDeleteDialog();

      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();

      await expect.element(page.getByText(detail)).toBeInTheDocument();
      // The books are loaded again to show what's there now.
      await expect.element(page.getByText('“Emma” by Some Author')).toBeInTheDocument();
      const confirm = page.getByRole('button', { name: 'Delete request and 2 books' });
      await expect.element(confirm).toBeEnabled();
      await confirm.click();

      await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(2);
      expect(vi.mocked(deleteRequest).mock.calls).toEqual([
        ['TEX-12345-1', 1],
        ['TEX-12345-1', 2],
      ]);
      await expect.poll(() => vi.mocked(toast.success).mock.calls.length).toBe(1);
      expect(toast.success).toHaveBeenCalledWith('Request and its 2 books deleted');
    } finally {
      consoleSpy.mockRestore();
    }
  });

  describe('when the delete fails without a refusal', () => {
    const UNCONFIRMED =
      "The delete couldn't be confirmed. Check the request in the list before trying again.";
    let loads: number;

    // The inmate page's list, from the inmate query a failed delete may
    // reload: the reload gives `reloaded`.
    // `later` answers every load after the reload (the "Load again" button).
    async function renderInmate(reloaded: Request[], later: Request[] = reloaded) {
      loads = 0;
      function InmateRequests() {
        const { data, refetch } = useQuery({
          queryKey: ['inmates', 'Texas', 12345],
          queryFn: () => {
            loads += 1;
            return { requests: loads === 1 ? [mockRequests[0]] : loads === 2 ? reloaded : later };
          },
        });
        return data ? (
          <>
            <button onClick={() => refetch()}>Load again</button>
            <RequestList requests={data.requests} jurisdiction="Texas" inmateId={12345} />
          </>
        ) : null;
      }
      await render(
        <QueryWrapper>
          <InmateRequests />
        </QueryWrapper>
      );
      await page.getByRole('button', { name: /delete request/i }).click();
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it.each([
      ['a 502 from the proxy', new ApiError(502, '<html>Bad Gateway</html>')],
      ['no answer', new TypeError('NetworkError when attempting to fetch resource.')],
    ])("says a delete answered by %s couldn't be confirmed, and reloads", async (_, error) => {
      vi.mocked(deleteRequest).mockRejectedValue(error);
      // Not deleted after all: the reloaded list still has it.
      await renderInmate([mockRequests[0]]);

      await page.getByRole('button', { name: 'Delete', exact: true }).click();

      await expect.element(page.getByText(UNCONFIRMED)).toBeInTheDocument();
      expect(await page.getByText(/Bad Gateway|NetworkError/).query()).toBeNull();
      await expect.poll(() => loads).toBe(2);
      await expect.element(page.getByRole('dialog', { name: 'Delete Request' })).toBeVisible();
    });

    it('fails at once while the browser is offline, instead of deleting on reconnect', async () => {
      // Offline, fetch fails without an answer.
      vi.mocked(deleteRequest).mockRejectedValue(
        new TypeError('NetworkError when attempting to fetch resource.')
      );
      await renderInmate([mockRequests[0]]);
      await expect.element(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
      onlineManager.setOnline(false);
      try {
        await page.getByRole('button', { name: 'Delete', exact: true }).click();

        await expect.element(page.getByText(UNCONFIRMED)).toBeInTheDocument();
        expect(deleteRequest).toHaveBeenCalledTimes(1);
        await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      } finally {
        onlineManager.setOnline(true);
      }
      // Nothing held back is sent on reconnect.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(deleteRequest).toHaveBeenCalledTimes(1);
    });

    it('closes when the reloaded list shows the request deleted after all', async () => {
      vi.mocked(deleteRequest).mockRejectedValue(new ApiError(502, '<html>Bad Gateway</html>'));
      await renderInmate([]);

      await page.getByRole('button', { name: 'Delete', exact: true }).click();

      await expect.poll(() => loads).toBe(2);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      await expect.element(page.getByText(/no requests yet/i)).toBeInTheDocument();
      // The row's going answers it: no toast saying it couldn't be confirmed.
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("doesn't reopen by itself when a stale list shows the request again", async () => {
      vi.mocked(getPackage).mockResolvedValue(packageWith([book(1, 'Dune')]));
      vi.mocked(deleteRequest).mockRejectedValue(new ApiError(502, '<html>Bad Gateway</html>'));
      await renderInmate([], [mockRequests[0]]);

      await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
      await expect.poll(() => loads).toBe(2);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

      await page.getByRole('button', { name: 'Load again' }).click();
      await expect.poll(() => loads).toBe(3);
      await expect.element(page.getByRole('button', { name: /delete request/i })).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();

      // Opened again, it starts afresh: no old error.
      await page.getByRole('button', { name: /delete request/i }).click();
      await expect.element(page.getByText('“Dune” by Some Author')).toBeInTheDocument();
      expect(await page.getByText(/couldn't be confirmed/).query()).toBeNull();
    });

    it('closes, says so and reloads when the request was deleted elsewhere', async () => {
      vi.mocked(deleteRequest).mockRejectedValue(
        new ApiError(404, 'Request not found.', { detail: 'Request not found.' })
      );
      // A reload that still has it (not caught up yet) doesn't keep the
      // dialog open.
      await renderInmate([mockRequests[0]]);

      await page.getByRole('button', { name: 'Delete', exact: true }).click();

      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith(
        'This request was deleted, probably at another station.'
      );
      await expect.poll(() => loads).toBe(2);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("shows a generic message, not a 422's field errors, and doesn't reload", async () => {
      vi.mocked(deleteRequest).mockRejectedValue(
        new ApiError(422, '[{"loc":["query"]}]', { detail: [{ loc: ['query'] }] })
      );
      await renderInmate([]);

      await page.getByRole('button', { name: 'Delete', exact: true }).click();

      await expect
        .element(page.getByText('The request could not be deleted. Try again.'))
        .toBeInTheDocument();
      expect(await page.getByText(/loc/).query()).toBeNull();
      expect(loads).toBe(1);
      expect(getPackage).toHaveBeenCalledTimes(1);
    });
  });

  it('shows only the latest load when the dialog is reopened', async () => {
    let finishFirst: (pkg: Package) => void = () => {};
    vi.mocked(getPackage)
      .mockReturnValueOnce(
        new Promise<Package>((resolve) => {
          finishFirst = resolve;
        })
      )
      .mockResolvedValueOnce(packageWith([book(2, 'Emma')], 7));
    await openDeleteDialog();
    await page.getByRole('button', { name: /cancel/i }).click();
    await page.getByRole('button', { name: /delete request/i }).click();
    await expect.element(page.getByText('“Emma” by Some Author')).toBeInTheDocument();

    finishFirst(packageWith([book(1, 'Dune')], 3));

    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(page.getByText('“Emma” by Some Author')).toBeInTheDocument();
    expect(await page.getByText('“Dune” by Some Author').query()).toBeNull();
  });

  it('offers to load the books again when they could not be loaded', async () => {
    vi.mocked(getPackage)
      .mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'))
      .mockResolvedValueOnce(packageWith([book(1, 'Dune')], 6));
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await openDeleteDialog();

    await expect
      .element(page.getByText("The package's books couldn't be loaded.", { exact: false }))
      .toBeInTheDocument();
    await page.getByRole('button', { name: 'Retry' }).click();

    await expect.element(page.getByText('“Dune” by Some Author')).toBeInTheDocument();
    expect(await page.getByText("couldn't be loaded", { exact: false }).query()).toBeNull();
    await page.getByRole('button', { name: 'Delete request and 1 book' }).click();
    await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(1);
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-1', 6);
  });

  it.each([
    [
      'tossed at another station (409)',
      new ApiError(409, 'Request was tossed, so it has no package.', {
        detail: 'Request was tossed, so it has no package.',
      }),
    ],
    ['gone (404)', new ApiError(404, 'Request not found.', { detail: 'Request not found.' })],
  ])('offers no retry for a package the server says is %s', async (_, error) => {
    vi.mocked(getPackage).mockRejectedValue(error);
    await openDeleteDialog();

    await expect.element(page.getByText(/are you sure/i)).toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
    expect(await page.getByText("couldn't be loaded", { exact: false }).query()).toBeNull();
    expect(await page.getByRole('button', { name: 'Retry' }).query()).toBeNull();
  });

  it('deletes a request without books when its package cannot be loaded', async () => {
    vi.mocked(getPackage).mockRejectedValue(new ApiError(409, 'Request was tossed.'));
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await openDeleteDialog();

    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(1);
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-1', undefined);
  });

  it("doesn't load books for a tossed request", async () => {
    vi.mocked(deleteRequest).mockResolvedValue(undefined);
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[1]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    await page.getByRole('button', { name: /delete request/i }).click();
    await expect.element(page.getByText(/are you sure/i)).toBeInTheDocument();
    expect(await page.getByText("couldn't be loaded", { exact: false }).query()).toBeNull();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect.poll(() => vi.mocked(deleteRequest).mock.calls.length).toBe(1);
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-2', undefined);
    expect(getPackage).not.toHaveBeenCalled();
  });

  it('reports a books load that failed on the server, and not a refused one', async () => {
    const realFetch = window.fetch;
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    window.fetch = fetchSpy;
    resetErrorReporting();
    const request = { method: 'GET', route: '/requests/:id', operation: 'api.packages.get' };
    try {
      vi.mocked(getPackage)
        .mockRejectedValueOnce(new ApiError(500, 'Internal Server Error', undefined, request))
        .mockRejectedValueOnce(
          new ApiError(
            409,
            'Request was tossed, so it has no package.',
            { detail: 'Request was tossed, so it has no package.' },
            request
          )
        );
      await openDeleteDialog();
      // Without its books, the delete still goes (the server refuses it if
      // there are any).
      await expect.element(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: /cancel/i }).click();
      await page.getByRole('button', { name: /delete request/i }).click();
      await expect.element(page.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();

      expect(getPackage).toHaveBeenCalledTimes(2);
      const reports = fetchSpy.mock.calls
        .filter(([url]) => url === '/api/client-errors')
        .map(([, init]) => JSON.parse(init.body));
      expect(reports).toEqual([
        expect.objectContaining({
          logger: 'api.packages.get',
          msg: 'GET /api/requests/:id failed with 500',
          data: expect.objectContaining({
            status: 500,
            operation: 'api.packages.get',
            hook: 'RequestList.deleteBooks',
          }),
        }),
      ]);
    } finally {
      window.fetch = realFetch;
    }
  });

  it('should not show print button for tossed requests', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[1]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    // Tossed request should not have a print button
    const printButton = page.getByRole('button', { name: /print request label/i });
    expect(await printButton.query()).toBeNull();

    // But should still have a delete button
    const deleteButton = page.getByRole('button', { name: /delete request/i });
    await expect.element(deleteButton).toBeInTheDocument();
  });

  it('should open delete dialog when delete button is clicked', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const deleteButton = page.getByRole('button', { name: /delete request/i });
    await deleteButton.click();

    const dialogTitle = page.getByText(/delete request/i);
    await expect.element(dialogTitle).toBeInTheDocument();

    const confirmMessage = page.getByText(/are you sure/i);
    await expect.element(confirmMessage).toBeInTheDocument();
  });

  it('should close delete dialog when cancel is clicked', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={[mockRequests[0]]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );

    const deleteButton = page.getByRole('button', { name: /delete request/i });
    await deleteButton.click();

    const cancelButton = page.getByRole('button', { name: /cancel/i });
    await cancelButton.click();

    // Dialog should be closed
    const dialogTitle = page.getByText(/^delete request$/i);
    expect(await dialogTitle.query()).toBeNull();
  });

  it('should render children in the form area', async () => {
    await render(
      <QueryWrapper>
        <RequestList requests={mockRequests} jurisdiction="Texas" inmateId={12345}>
          <div>Test Child Content</div>
        </RequestList>
      </QueryWrapper>
    );

    const child = page.getByText('Test Child Content');
    await expect.element(child).toBeInTheDocument();
  });
});

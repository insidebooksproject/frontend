import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { QueryWrapper } from '@/test/utils';
import { toast } from 'sonner';
import { RequestList, LabelPdfNotice } from './RequestList';
import { printRequestLabel } from '@/hooks';
import { deleteRequest } from '@/lib/api/requests';
import type { Request } from '@/types';
import { ApiError } from '@/lib/api/client';
import { resetErrorReporting } from '@/lib/errorReporting';

vi.mock('@/lib/api/requests');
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

describe('RequestList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(deleteRequest).toHaveBeenCalledWith('TEX-12345-1');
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

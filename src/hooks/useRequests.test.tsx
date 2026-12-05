import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { createWrapper } from '@/test/utils';
import {
  useInmateWarnings,
  useCreateRequest,
  useDeleteRequest,
  useValidateRequest,
  useUpdateRequest,
  useValidateRequestUpdate,
  printRequestLabel,
} from './useRequests';
import * as api from '@/lib/api';
import { ApiError } from '@/lib/api/client';
import * as printServer from '@/lib/printServer';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Jurisdiction, RequestCreate, RequestUpdate } from '@/types';

// Mock the API module
vi.mock('@/lib/api', () => ({
  getInmateWarnings: vi.fn(),
  createRequest: vi.fn(),
  deleteRequest: vi.fn(),
  validateRequest: vi.fn(),
  updateRequest: vi.fn(),
  validateRequestUpdate: vi.fn(),
  getRequestLabel: vi.fn(),
  getRequestLabelPdfUrl: vi.fn((code: string) => `/api/requests/${code}/label.pdf`),
}));

// Mock the print server client
vi.mock('@/lib/printServer', () => ({
  printLabelViaPrintServer: vi.fn(),
}));

// Test components
function InmateWarningsTest({ jurisdiction, id }: { jurisdiction: Jurisdiction; id: number }) {
  const { data, isLoading, isError, error } = useInmateWarnings(jurisdiction, id);
  if (isLoading) return <div>Loading...</div>;
  if (isError) return <div>Error: {(error as Error).message}</div>;
  if (data) return <div data-testid="result">{JSON.stringify(data)}</div>;
  return null;
}

function CreateRequestTest({
  jurisdiction,
  id,
  data,
}: {
  jurisdiction: Jurisdiction;
  id: number;
  data: RequestCreate;
}) {
  const mutation = useCreateRequest(jurisdiction, id);
  return (
    <div>
      <button onClick={() => mutation.mutate(data)}>Mutate</button>
      {mutation.isPending && <div>Pending</div>}
      {mutation.isSuccess && <div>Success</div>}
      {mutation.isError && <div>Error: {(mutation.error as Error).message}</div>}
      {mutation.data && <div data-testid="result">{JSON.stringify(mutation.data)}</div>}
    </div>
  );
}

function DeleteRequestTest({
  jurisdiction,
  id,
  code = 'TEX-12345-1',
}: {
  jurisdiction: Jurisdiction;
  id: number;
  code?: string;
}) {
  const mutation = useDeleteRequest(jurisdiction, id);
  return (
    <div>
      <button data-testid="delete-btn" onClick={() => mutation.mutate({ code })}>
        Delete
      </button>
      {mutation.isPending && <div>Pending</div>}
      {mutation.isSuccess && <div>Success</div>}
      {mutation.isError && <div>Error: {(mutation.error as Error).message}</div>}
    </div>
  );
}

function ValidateRequestTest({
  jurisdiction,
  id,
  data,
}: {
  jurisdiction: Jurisdiction;
  id: number;
  data: RequestCreate;
}) {
  const mutation = useValidateRequest(jurisdiction, id);
  return (
    <div>
      <button onClick={() => mutation.mutate(data)}>Mutate</button>
      {mutation.isPending && <div>Pending</div>}
      {mutation.isSuccess && <div>Success</div>}
      {mutation.isError && <div>Error: {(mutation.error as Error).message}</div>}
      {mutation.data && <div data-testid="result">{JSON.stringify(mutation.data)}</div>}
    </div>
  );
}

function UpdateRequestTest({
  jurisdiction,
  id,
  code,
  data,
}: {
  jurisdiction: Jurisdiction;
  id: number;
  code: string;
  data: RequestUpdate;
}) {
  const mutation = useUpdateRequest(jurisdiction, id);
  return (
    <div>
      <button onClick={() => mutation.mutate({ code, data })}>Mutate</button>
      {mutation.isPending && <div>Pending</div>}
      {mutation.isSuccess && <div>Success</div>}
      {mutation.isError && <div>Error: {(mutation.error as Error).message}</div>}
    </div>
  );
}

function ValidateRequestUpdateTest({ code, data }: { code: string; data: RequestUpdate }) {
  const mutation = useValidateRequestUpdate('Texas', 12345);
  return (
    <div>
      <button onClick={() => mutation.mutate({ code, data })}>Mutate</button>
      {mutation.isSuccess && <div>Success</div>}
      {mutation.data && <div data-testid="result">{JSON.stringify(mutation.data)}</div>}
    </div>
  );
}

function testQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

describe('useRequests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('useInmateWarnings', () => {
    it('should fetch inmate warnings', async () => {
      const mockWarnings = {
        entry_age: undefined,
        release: 'Release date is in the past',
      };

      vi.mocked(api.getInmateWarnings).mockResolvedValue(mockWarnings);

      const Wrapper = createWrapper();
      await render(<InmateWarningsTest jurisdiction="Texas" id={12345} />, { wrapper: Wrapper });

      const result = page.getByTestId('result');
      await expect.element(result).toHaveTextContent(JSON.stringify(mockWarnings));

      expect(api.getInmateWarnings).toHaveBeenCalledWith('Texas', 12345);
    });

    it('should use correct query key', async () => {
      const mockWarnings = {
        entry_age: undefined,
        release: undefined,
      };

      vi.mocked(api.getInmateWarnings).mockResolvedValue(mockWarnings);

      const Wrapper = createWrapper();
      await render(<InmateWarningsTest jurisdiction="Federal" id={67890} />, { wrapper: Wrapper });

      const result = page.getByTestId('result');
      await expect.element(result).toBeInTheDocument();

      expect(api.getInmateWarnings).toHaveBeenCalledWith('Federal', 67890);
    });

    it('should handle fetch errors', async () => {
      vi.mocked(api.getInmateWarnings).mockRejectedValue(new Error('Failed to fetch warnings'));

      const Wrapper = createWrapper();
      await render(<InmateWarningsTest jurisdiction="Texas" id={12345} />, { wrapper: Wrapper });

      const error = page.getByText('Error: Failed to fetch warnings');
      await expect.element(error).toBeInTheDocument();
    });
  });

  describe('useCreateRequest', () => {
    it('should create request successfully', async () => {
      const requestData = {
        date_postmarked: '2024-12-20',
        date_processed: '2024-12-21',
        action: 'Filled' as const,
      };

      const createdRequest = {
        index: 1,
        code: 'TEX-12345-1',
        ...requestData,
      };

      vi.mocked(api.createRequest).mockResolvedValue(createdRequest);

      const Wrapper = createWrapper();
      await render(<CreateRequestTest jurisdiction="Texas" id={12345} data={requestData} />, {
        wrapper: Wrapper,
      });

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      expect(api.createRequest).toHaveBeenCalledWith('Texas', 12345, requestData);

      const result = page.getByTestId('result');
      await expect.element(result).toHaveTextContent(JSON.stringify(createdRequest));
    });

    it('should invalidate inmate query on success', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });

      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );

      const createdRequest = {
        index: 1,
        code: 'TEX-12345-1',
        date_postmarked: '2024-12-20',
        date_processed: '2024-12-21',
        action: 'Filled' as const,
      };

      vi.mocked(api.createRequest).mockResolvedValue(createdRequest);

      await render(
        <CreateRequestTest
          jurisdiction="Texas"
          id={12345}
          data={{
            date_postmarked: '2024-12-20',
            date_processed: '2024-12-21',
            action: 'Filled',
          }}
        />,
        { wrapper: Wrapper }
      );

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      // Should invalidate the inmate query to refresh requests list
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['inmates', 'Texas', 12345] });
    });

    it('should handle creation errors', async () => {
      vi.mocked(api.createRequest).mockRejectedValue(new Error('Failed to create request'));

      const Wrapper = createWrapper();
      await render(
        <CreateRequestTest
          jurisdiction="Texas"
          id={12345}
          data={{
            date_postmarked: '2024-12-20',
            date_processed: '2024-12-21',
            action: 'Filled',
          }}
        />,
        { wrapper: Wrapper }
      );

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const error = page.getByText('Error: Failed to create request');
      await expect.element(error).toBeInTheDocument();
    });
  });

  describe('useDeleteRequest', () => {
    it('should delete request successfully', async () => {
      vi.mocked(api.deleteRequest).mockResolvedValue(undefined);

      const Wrapper = createWrapper();
      await render(<DeleteRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" />, {
        wrapper: Wrapper,
      });

      const button = page.getByTestId('delete-btn');
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      expect(api.deleteRequest).toHaveBeenCalledWith('TEX-12345-1', undefined);
    });

    it('should invalidate inmate query on success', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });

      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );

      vi.mocked(api.deleteRequest).mockResolvedValue(undefined);

      await render(<DeleteRequestTest jurisdiction="Federal" id={67890} code="FED-67890-2" />, {
        wrapper: Wrapper,
      });

      const button = page.getByTestId('delete-btn');
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['inmates', 'Federal', 67890] });
    });

    it('should handle deletion errors', async () => {
      vi.mocked(api.deleteRequest).mockRejectedValue(new Error('Failed to delete request'));

      const Wrapper = createWrapper();
      await render(<DeleteRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" />, {
        wrapper: Wrapper,
      });

      const button = page.getByTestId('delete-btn');
      await button.click();

      const error = page.getByText('Error: Failed to delete request');
      await expect.element(error).toBeInTheDocument();
    });
  });

  describe('useValidateRequest', () => {
    it('should validate request successfully', async () => {
      const requestData = {
        date_postmarked: '2024-12-20',
        date_processed: '2024-12-21',
        action: 'Filled' as const,
      };

      const validationResult = {
        entry_age: undefined,
        release: undefined,
        postmarkdate: undefined,
      };

      vi.mocked(api.validateRequest).mockResolvedValue(validationResult);

      const Wrapper = createWrapper();
      await render(<ValidateRequestTest jurisdiction="Texas" id={12345} data={requestData} />, {
        wrapper: Wrapper,
      });

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      expect(api.validateRequest).toHaveBeenCalledWith('Texas', 12345, requestData);

      const result = page.getByTestId('result');
      await expect.element(result).toHaveTextContent(JSON.stringify(validationResult));
    });

    it('should handle validation errors', async () => {
      vi.mocked(api.validateRequest).mockRejectedValue(new Error('Validation failed'));

      const Wrapper = createWrapper();
      await render(
        <ValidateRequestTest
          jurisdiction="Texas"
          id={12345}
          data={{
            date_postmarked: '2024-12-20',
            date_processed: '2024-12-21',
            action: 'Filled',
          }}
        />,
        { wrapper: Wrapper }
      );

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const error = page.getByText('Error: Validation failed');
      await expect.element(error).toBeInTheDocument();
    });

    it('should not invalidate queries on success (validation only)', async () => {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });

      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      );

      vi.mocked(api.validateRequest).mockResolvedValue({
        entry_age: undefined,
        release: undefined,
        postmarkdate: undefined,
      });

      await render(
        <ValidateRequestTest
          jurisdiction="Texas"
          id={12345}
          data={{
            date_postmarked: '2024-12-20',
            date_processed: '2024-12-21',
            action: 'Filled',
          }}
        />,
        { wrapper: Wrapper }
      );

      const button = page.getByRole('button', { name: 'Mutate' });
      await button.click();

      const success = page.getByText('Success');
      await expect.element(success).toBeInTheDocument();

      // Validation should NOT invalidate queries
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('useUpdateRequest', () => {
    const updated = {
      index: 1,
      code: 'TEX-12345-1',
      date_postmarked: '2024-12-19',
      date_processed: '2024-12-21',
      action: 'Filled' as const,
    };
    const data: RequestUpdate = { date_postmarked: '2024-12-19', action: 'Filled' };

    it('updates the request by its code and invalidates the inmate query', async () => {
      const queryClient = testQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      vi.mocked(api.updateRequest).mockResolvedValue(updated);

      await render(
        <UpdateRequestTest jurisdiction="Federal" id={67890} code="FED-1" data={data} />,
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          ),
        }
      );
      await page.getByRole('button', { name: 'Mutate' }).click();

      await expect.element(page.getByText('Success')).toBeInTheDocument();
      expect(api.updateRequest).toHaveBeenCalledWith('FED-1', data);
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['inmates', 'Federal', 67890] });
    });

    it('puts the saved request in the cached inmate and succeeds before the reload', async () => {
      const queryClient = testQueryClient();
      vi.mocked(api.updateRequest).mockResolvedValue(updated);
      const other = { ...updated, index: 2, code: 'TEX-12345-2', date_postmarked: '2024-12-01' };
      const before = { requests: [{ ...updated, date_postmarked: '2024-12-20' }, other] };
      let loads = 0;
      // The first load answers; the reload the edit starts never does.
      const loadInmate = () => {
        loads += 1;
        return loads === 1 ? Promise.resolve(before) : new Promise<never>(() => {});
      };
      function InmateQuery() {
        const { data: inmate } = useQuery({
          queryKey: ['inmates', 'Texas', 12345],
          queryFn: loadInmate,
        });
        return (
          <div>
            Postmarks: {inmate?.requests.map((request) => request.date_postmarked).join(', ')}
          </div>
        );
      }

      await render(
        <>
          <InmateQuery />
          <UpdateRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" data={data} />
        </>,
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          ),
        }
      );
      await expect.element(page.getByText('Postmarks: 2024-12-20, 2024-12-01')).toBeInTheDocument();
      await page.getByRole('button', { name: 'Mutate' }).click();

      await expect.element(page.getByText('Success')).toBeInTheDocument();
      await expect.element(page.getByText('Postmarks: 2024-12-19, 2024-12-01')).toBeInTheDocument();
      // The reload was started, in the background.
      expect(loads).toBe(2);
    });

    it('keeps a load of the inmate begun before the save from overwriting it', async () => {
      // The volunteer left the inmate's page while its reload was in flight,
      // then the save answered: the query is inactive, so invalidating it
      // doesn't refetch it (and so doesn't cancel the old load either).
      const queryClient = testQueryClient();
      const key = ['inmates', 'Texas', 12345];
      const before = { requests: [{ ...updated, date_postmarked: '2024-12-20' }] };
      let answerLoad = () => {};
      queryClient.setQueryData(key, before);
      // Cancelled by the save, so it rejects.
      queryClient
        .fetchQuery({
          queryKey: key,
          queryFn: () =>
            new Promise<typeof before>((resolve) => {
              answerLoad = () => resolve(before);
            }),
        })
        .catch(() => {});
      vi.mocked(api.updateRequest).mockResolvedValue(updated);

      await render(
        <UpdateRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" data={data} />,
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          ),
        }
      );
      await page.getByRole('button', { name: 'Mutate' }).click();
      await expect.element(page.getByText('Success')).toBeInTheDocument();

      answerLoad();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(queryClient.getQueryData(key)).toEqual({ requests: [updated] });
    });

    it("shows the server's refusal as the error", async () => {
      vi.mocked(api.updateRequest).mockRejectedValue(
        new Error('Request has books recorded; delete them first.')
      );

      await render(
        <UpdateRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" data={data} />,
        { wrapper: createWrapper() }
      );
      await page.getByRole('button', { name: 'Mutate' }).click();

      await expect
        .element(page.getByText('Error: Request has books recorded; delete them first.'))
        .toBeInTheDocument();
    });

    it.each([
      ['no answer', new TypeError('NetworkError when attempting to fetch resource.'), true],
      ['a 404', new ApiError(404, 'Request not found.', { detail: 'Request not found.' }), true],
      ['a 409', new ApiError(409, 'Request has books.', { detail: 'Request has books.' }), false],
      ['a 502', new ApiError(502, '<html></html>'), true],
      ['a 422', new ApiError(422, '[]', { detail: [] }), false],
    ])('reloads the inmate after %s only if the list may be wrong', async (_, error, reloads) => {
      const queryClient = testQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      vi.mocked(api.updateRequest).mockRejectedValue(error);

      await render(
        <UpdateRequestTest jurisdiction="Texas" id={12345} code="TEX-12345-1" data={data} />,
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          ),
        }
      );
      await page.getByRole('button', { name: 'Mutate' }).click();

      await expect.element(page.getByText(/^Error:/)).toBeInTheDocument();
      if (reloads) {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['inmates', 'Texas', 12345] });
      } else {
        expect(invalidateSpy).not.toHaveBeenCalled();
      }
    });
  });

  describe('useValidateRequestUpdate', () => {
    it('validates the edit by the request code without invalidating anything', async () => {
      const queryClient = testQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const warnings = { postmarkdate: 'Another request was filled recently' };
      vi.mocked(api.validateRequestUpdate).mockResolvedValue(warnings);
      const data: RequestUpdate = { date_postmarked: '2024-12-19', action: 'Filled' };

      await render(<ValidateRequestUpdateTest code="TEX-12345-1" data={data} />, {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      });
      await page.getByRole('button', { name: 'Mutate' }).click();

      await expect.element(page.getByTestId('result')).toHaveTextContent(JSON.stringify(warnings));
      expect(api.validateRequestUpdate).toHaveBeenCalledWith('TEX-12345-1', data);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('printRequestLabel', () => {
    let openSpy: MockInstance;

    beforeEach(() => {
      openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    });

    afterEach(() => {
      openSpy.mockRestore();
      vi.clearAllMocks();
    });

    it('should print via print server without opening a window', async () => {
      const mockBlob = new Blob(['fake image data'], { type: 'image/png' });
      vi.mocked(api.getRequestLabel).mockResolvedValue(mockBlob);
      vi.mocked(printServer.printLabelViaPrintServer).mockResolvedValue(undefined);

      const result = await printRequestLabel('TEX-12345-1');

      expect(result).toEqual({ method: 'print-server' });
      expect(api.getRequestLabel).toHaveBeenCalledWith('TEX-12345-1');
      expect(printServer.printLabelViaPrintServer).toHaveBeenCalledWith(mockBlob);
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('should return the label PDF URL, not open it, when the print server fails', async () => {
      const mockBlob = new Blob(['fake image data'], { type: 'image/png' });
      vi.mocked(api.getRequestLabel).mockResolvedValue(mockBlob);
      vi.mocked(printServer.printLabelViaPrintServer).mockRejectedValue(
        new Error('Print server is unreachable')
      );

      const result = await printRequestLabel('TEX-12345-1');

      expect(result).toEqual({
        method: 'browser',
        printServerError: 'Print server is unreachable',
        pdfUrl: '/api/requests/TEX-12345-1/label.pdf',
      });
      expect(api.getRequestLabelPdfUrl).toHaveBeenCalledWith('TEX-12345-1');
      // Opening it after the async failure could be blocked as a popup
      expect(openSpy).not.toHaveBeenCalled();
    });

    it('should handle label fetch errors without trying to print', async () => {
      vi.mocked(api.getRequestLabel).mockRejectedValue(new Error('Failed to get label'));

      await expect(printRequestLabel('TEX-12345-1')).rejects.toThrow('Failed to get label');

      expect(printServer.printLabelViaPrintServer).not.toHaveBeenCalled();
      expect(openSpy).not.toHaveBeenCalled();
    });
  });
});

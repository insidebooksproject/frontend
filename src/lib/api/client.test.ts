import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  apiGet,
  apiPost,
  apiDelete,
  ApiError,
  ApiParseError,
  refusalReason,
  routeTemplate,
} from './client';

// Mock fetch globally
const mockFetch = vi.fn();
window.fetch = mockFetch;

describe('API Client', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  describe('apiGet', () => {
    it('should make GET request with correct URL', async () => {
      mockFetch.mockResolvedValue(
        new Response(JSON.stringify({ id: 1, name: 'test' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const result = await apiGet('/test', 'api.test.get');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/test'),
        expect.objectContaining({
          method: 'GET',
        })
      );
      expect(result).toEqual({ id: 1, name: 'test' });
    });

    it('should throw ApiError for failed response', async () => {
      mockFetch.mockResolvedValue(
        new Response('Not Found', {
          status: 404,
          statusText: 'Not Found',
        })
      );

      await expect(apiGet('/test', 'api.test.get')).rejects.toThrow(ApiError);
    });

    it('should extract error message from JSON response', async () => {
      mockFetch.mockResolvedValue(
        new Response(JSON.stringify({ detail: 'Query must be an inmate name or ID.' }), {
          status: 400,
          statusText: 'Bad Request',
          headers: { 'Content-Type': 'application/json' },
        })
      );

      try {
        await apiGet('/test', 'api.test.get');
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).message).toBe('Query must be an inmate name or ID.');
        expect((error as ApiError).status).toBe(400);
      }
    });
  });

  describe('apiPost', () => {
    it('should make POST request with body', async () => {
      mockFetch.mockResolvedValue(
        new Response(JSON.stringify({ id: 1 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const data = { name: 'test' };
      await apiPost('/test', data, 'api.test.create');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/test'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(data),
        })
      );
    });
  });

  describe('a deadline', () => {
    it('is given to a call only when asked for', async () => {
      mockFetch.mockResolvedValue(new Response(null, { status: 204 }));

      await apiDelete('/test/1', 'api.test.delete');
      await apiDelete('/test/1', 'api.test.delete', { timeoutMs: 1000 });

      expect(mockFetch.mock.calls[0][1]).not.toHaveProperty('signal');
      expect(mockFetch.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('apiDelete', () => {
    it('should handle 204 No Content response', async () => {
      mockFetch.mockResolvedValue(
        new Response(null, {
          status: 204,
        })
      );

      const result = await apiDelete('/test/1', 'api.test.delete');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/test/1'),
        expect.objectContaining({
          method: 'DELETE',
        })
      );
      expect(result).toBeUndefined();
    });
  });

  describe('error reports', () => {
    it('turns a path into its route template', () => {
      expect(routeTemplate('/requests/TEX-00012345-1/items/7?confirm_registered=true')).toBe(
        '/requests/:id/items/:id'
      );
      expect(routeTemplate('/inmates/Texas/12345/lookups')).toBe('/inmates/:id/:id/lookups');
      expect(routeTemplate('/inmates?query=jane%20doe')).toBe('/inmates');
      expect(routeTemplate('/units/Texas/Wynne%20Unit')).toBe('/units/:id/:id');
      expect(routeTemplate('/books/upc/012345678905')).toBe('/books/upc/:id');
      expect(routeTemplate('/requests/TEX-1-1/label.pdf')).toBe('/requests/:id/label.pdf');
    });

    it('records the failed call on an ApiError', async () => {
      mockFetch.mockResolvedValue(new Response('{"detail": "x"}', { status: 500 }));
      const error = await apiDelete('/requests/TEX-1-1/items/3', 'api.items.delete').catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).request).toEqual({
        method: 'DELETE',
        route: '/requests/:id/items/:id',
        operation: 'api.items.delete',
      });
    });

    it('throws a SyntaxError naming the call for an answer that is not JSON', async () => {
      mockFetch.mockResolvedValue(new Response('<html></html>', { status: 200 }));
      const error = await apiGet('/units', 'api.units.list').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SyntaxError);
      expect(error).toBeInstanceOf(ApiParseError);
      expect((error as ApiParseError).request.operation).toBe('api.units.list');
      expect(String(error)).toMatch(/^SyntaxError: /);
    });
  });

  describe('refusalReason', () => {
    async function failure(status: number, text: string) {
      mockFetch.mockResolvedValue(new Response(text, { status }));
      return apiPost('/requests/TEX-1-1', {}, 'api.test.post').catch((e: unknown) => e);
    }

    it("is a 4xx answer's detail text", async () => {
      const error = await failure(409, '{"detail": "Request has books recorded."}');
      expect(refusalReason(error)).toBe('Request has books recorded.');
      expect(refusalReason(await failure(404, '{"detail": "Request not found."}'))).toBe(
        'Request not found.'
      );
    });

    it('is null for a 5xx answer, even with a detail', async () => {
      expect(refusalReason(await failure(502, '<html><h1>502 Bad Gateway</h1></html>'))).toBe(null);
      expect(refusalReason(await failure(500, '{"detail": "Internal error"}'))).toBe(null);
    });

    it('is null for a 4xx answer without detail text', async () => {
      const fields = '{"detail": [{"loc": ["body", "action"], "msg": "Field required"}]}';
      expect(refusalReason(await failure(422, fields))).toBe(null);
      expect(refusalReason(await failure(404, 'Not Found'))).toBe(null);
      expect(refusalReason(await failure(400, 'null'))).toBe(null);
    });

    it('is null for an error that had no answer', () => {
      expect(refusalReason(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(
        null
      );
    });
  });
});

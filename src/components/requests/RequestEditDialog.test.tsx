import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { QueryWrapper } from '@/test/utils';
import { RequestList } from './RequestList';
import * as serverConfigApi from '@/lib/api/serverConfig';
import type { Request } from '@/types';

// The real calendar and popover, inside the real dialog; the API answers
// through a fake fetch, so each test sees the URLs and bodies sent.
vi.mock('@/lib/api/serverConfig');
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

// 9:30 pm in Chicago (CST, UTC-6) on Thursday 2026-01-15: already the 16th in
// UTC.
vi.setSystemTime(new Date('2026-01-16T03:30:00Z'));

const filled: Request = {
  index: 1,
  code: 'TEX-12345-1',
  date_postmarked: '2026-01-10',
  date_processed: '2026-01-14',
  action: 'Filled',
};

const tossed: Request = {
  index: 2,
  code: 'TEX-12345-2',
  date_postmarked: '2026-01-12',
  date_processed: '2026-01-14',
  action: 'Tossed',
};

const BOOKS_RECORDED = 'Request has books recorded; delete them first.';

type Answer = { status: number; body: unknown };
// An Answer is sent as JSON; a Response as it is; a throw is a network failure.
// A promise of either is an answer that comes when the test resolves it.
type Route = (
  method: string,
  path: string,
  body: unknown
) => Answer | Response | Promise<Answer | Response> | undefined;

let route: Route;
let sent: { method: string; path: string; body: unknown }[];
const realFetch = window.fetch;

/** An answer the test gives later, with `resolve`. */
function later() {
  let resolve: (answer: Answer) => void = () => {};
  const promise = new Promise<Answer>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The calls sent to the API, but reads of the inmate. */
function writes() {
  return sent.filter(({ method }) => method !== 'GET');
}

function day(label: string) {
  return page.getByRole('button', { name: new RegExp(`January ${label}, 2026`) });
}

function dateButton() {
  return page.getByRole('button', { name: /USPS postmark date/ });
}

function saveButton() {
  return page.getByRole('button', { name: 'Save', exact: true });
}

async function renderList(requests: Request[]) {
  await render(
    <QueryWrapper>
      <RequestList requests={requests} jurisdiction="Texas" inmateId={12345} />
    </QueryWrapper>
  );
}

async function openEdit(rowDate: string) {
  await page
    .getByRole('row', { name: new RegExp(rowDate) })
    .getByRole('button', { name: 'Edit request' })
    .click();
  await expect.element(page.getByRole('dialog', { name: 'Edit Request' })).toBeInTheDocument();
}

describe('RequestEditDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(serverConfigApi.getServerConfig).mockResolvedValue({
      timezone: 'America/Chicago',
    });
    sent = [];
    route = () => undefined;
    window.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sent.push({ method, path, body });
      const answer = await route(method, path, body);
      if (answer instanceof Response) return answer;
      return answer ? json(answer.status, answer.body) : json(500, { detail: 'Not mocked' });
    }) as typeof fetch;
  });

  afterEach(() => {
    window.fetch = realFetch;
  });

  it('gives every row an Edit button, revealed like Delete', async () => {
    await renderList([filled, tossed]);

    const edits = await page.getByRole('button', { name: 'Edit request' }).all();
    expect(edits).toHaveLength(2);
    await expect.element(edits[0]).toHaveClass('opacity-0');
    await expect.element(edits[0]).toHaveClass('focus-visible:opacity-100');
  });

  it("opens filled in with the row's postmark date and action", async () => {
    await renderList([filled, tossed]);

    await openEdit('2026-01-12');

    await expect.element(dateButton()).toHaveTextContent('2026-01-12');
    await expect.element(page.getByRole('radio', { name: 'Tossed' })).toBeChecked();
    await expect.element(page.getByRole('radio', { name: 'Filled' })).not.toBeChecked();
  });

  it('keeps Save disabled until something differs from the request', async () => {
    await renderList([filled]);
    await openEdit('2026-01-10');

    await expect.element(saveButton()).toBeDisabled();
    await page.getByRole('radio', { name: 'Tossed' }).click();
    await expect.element(saveButton()).toBeEnabled();
    await page.getByRole('radio', { name: 'Filled' }).click();
    await expect.element(saveButton()).toBeDisabled();

    await dateButton().click();
    await day('9th').click();
    await expect.element(saveButton()).toBeEnabled();
    await dateButton().click();
    await day('10th').click();
    await expect.element(saveButton()).toBeDisabled();
  });

  it('saves a new postmark date for a filled request after checking it', async () => {
    route = (method, path, body) => {
      if (method === 'POST' && path === '/api/requests/TEX-12345-1/validate') {
        return { status: 200, body: {} };
      }
      if (method === 'PUT' && path === '/api/requests/TEX-12345-1') {
        return { status: 200, body: { ...filled, ...(body as object) } };
      }
    };
    await renderList([filled]);
    await openEdit('2026-01-10');

    await dateButton().click();
    await day('8th').click();
    await expect.element(dateButton()).toHaveTextContent('2026-01-08');
    await saveButton().click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    const body = { date_postmarked: '2026-01-08', action: 'Filled' };
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/requests/TEX-12345-1/validate', body },
      { method: 'PUT', path: '/api/requests/TEX-12345-1', body },
    ]);
    expect(toast.success).toHaveBeenCalledWith('Request updated');
  });

  it('tosses a filled request without checking for warnings', async () => {
    route = (method, path, body) => {
      if (method === 'PUT' && path === '/api/requests/TEX-12345-1') {
        return { status: 200, body: { ...filled, ...(body as object) } };
      }
    };
    await renderList([filled]);
    await openEdit('2026-01-10');

    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    // The postmark date goes back exactly as it came, not a day off.
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/api/requests/TEX-12345-1',
        body: { date_postmarked: '2026-01-10', action: 'Tossed' },
      },
    ]);
  });

  it('sends the stored postmark text back untouched when only the action changes', async () => {
    // Read as a Date, year 99 becomes 1999.
    const old: Request = { ...filled, date_postmarked: '0099-01-15' };
    route = (method, _path, body) => {
      if (method === 'PUT') return { status: 200, body: { ...old, ...(body as object) } };
    };
    await renderList([old]);
    await openEdit('0099-01-15');

    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/api/requests/TEX-12345-1',
        body: { date_postmarked: '0099-01-15', action: 'Tossed' },
      },
    ]);
  });

  it('shows the warnings for a request made filled, and goes back or saves anyway', async () => {
    route = (method, path, body) => {
      if (method === 'POST' && path === '/api/requests/TEX-12345-2/validate') {
        return { status: 200, body: { postmarkdate: 'A package was sent 10 days ago' } };
      }
      if (method === 'PUT' && path === '/api/requests/TEX-12345-2') {
        return { status: 200, body: { ...tossed, ...(body as object) } };
      }
    };
    await renderList([tossed]);
    await openEdit('2026-01-12');

    await page.getByRole('radio', { name: 'Filled' }).click();
    await saveButton().click();

    await expect.element(page.getByText('A package was sent 10 days ago')).toBeInTheDocument();
    await expect.element(page.getByRole('dialog', { name: 'Warnings Detected' })).toBeVisible();
    // Going back is the default.
    await expect.element(page.getByRole('button', { name: 'Go back' })).toHaveFocus();
    expect(writes().map(({ method }) => method)).toEqual(['POST']);

    await page.getByRole('button', { name: 'Go back' }).click();
    await expect.element(page.getByRole('radio', { name: 'Filled' })).toBeChecked();
    await expect.element(saveButton()).toHaveFocus();

    await saveButton().click();
    await page.getByRole('button', { name: 'Save anyway' }).click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    const body = { date_postmarked: '2026-01-12', action: 'Filled' };
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/requests/TEX-12345-2/validate', body },
      { method: 'POST', path: '/api/requests/TEX-12345-2/validate', body },
      { method: 'PUT', path: '/api/requests/TEX-12345-2', body },
    ]);
  });

  it('locks the date and action while checking, and saves what was checked', async () => {
    const check = later();
    route = (method, _path, body) => {
      if (method === 'POST') return check.promise;
      if (method === 'PUT') return { status: 200, body: { ...filled, ...(body as object) } };
    };
    await renderList([filled]);
    await openEdit('2026-01-10');
    await dateButton().click();
    await day('8th').click();
    await saveButton().click();

    const checking = page.getByRole('button', { name: 'Checking...' });
    await expect.element(checking).toHaveFocus();
    await expect.element(dateButton()).toBeDisabled();
    await expect.element(page.getByRole('radio', { name: 'Tossed' })).toBeDisabled();
    // A second press while checking is ignored.
    await userEvent.keyboard('{Enter}');

    check.resolve({ status: 200, body: {} });
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    const body = { date_postmarked: '2026-01-08', action: 'Filled' };
    expect(writes()).toEqual([
      { method: 'POST', path: '/api/requests/TEX-12345-1/validate', body },
      { method: 'PUT', path: '/api/requests/TEX-12345-1', body },
    ]);
  });

  it("can't go back from the warnings once the save is sent", async () => {
    const put = later();
    route = (method) => {
      if (method === 'POST') return { status: 200, body: { postmarkdate: 'Too soon' } };
      if (method === 'PUT') return put.promise;
    };
    await renderList([tossed]);
    await openEdit('2026-01-12');
    await page.getByRole('radio', { name: 'Filled' }).click();
    await saveButton().click();
    await page.getByRole('button', { name: 'Save anyway' }).click();

    await expect.element(page.getByRole('button', { name: 'Saving...' })).toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Go back' })).toBeDisabled();
    // A second press while saving is ignored.
    await page.getByRole('button', { name: 'Saving...' }).click();

    put.resolve({ status: 200, body: { ...tossed, action: 'Filled' } });
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(writes().map(({ method }) => method)).toEqual(['POST', 'PUT']);
  });

  describe('dismissed while a save is in flight', () => {
    // Each way to dismiss the dialog; Cancel is disabled once the PUT is sent.
    const dismissals: [string, () => Promise<unknown>][] = [
      ['Escape', () => userEvent.keyboard('{Escape}')],
      ['Cancel', () => page.getByRole('button', { name: 'Cancel' }).click()],
      ['the X', () => page.getByRole('button', { name: 'Close' }).click()],
      [
        'a click outside',
        async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
      ],
    ];

    async function startFilling(check: Promise<Answer>) {
      route = (method, _path, body) => {
        if (method === 'POST') return check;
        if (method === 'PUT') return { status: 200, body: { ...tossed, ...(body as object) } };
      };
      await renderList([tossed]);
      await openEdit('2026-01-12');
      await page.getByRole('radio', { name: 'Filled' }).click();
      await saveButton().click();
      await expect.element(page.getByRole('button', { name: 'Checking...' })).toBeInTheDocument();
    }

    it.each(dismissals)('never saves once dismissed by %s while checking', async (_, dismiss) => {
      const check = later();
      await startFilling(check.promise);

      await dismiss();
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      check.resolve({ status: 200, body: {} });
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(writes().map(({ method }) => method)).toEqual(['POST']);
      expect(toast.success).not.toHaveBeenCalled();
      await expect.element(page.getByRole('button', { name: 'Edit request' })).toHaveFocus();
    });

    it("leaves a reopened dialog alone when the first opening's check comes back", async () => {
      const check = later();
      await startFilling(check.promise);
      await userEvent.keyboard('{Escape}');
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      await openEdit('2026-01-12');

      check.resolve({ status: 200, body: { postmarkdate: 'Too soon' } });
      await new Promise((resolve) => setTimeout(resolve, 200));

      await expect.element(page.getByRole('dialog', { name: 'Edit Request' })).toBeVisible();
      await expect.element(page.getByText('Too soon')).not.toBeInTheDocument();
      await expect.element(page.getByRole('radio', { name: 'Tossed' })).toBeChecked();
      await expect.element(saveButton()).toBeDisabled();
      expect(writes().map(({ method }) => method)).toEqual(['POST']);
    });

    describe('during the closing animation', () => {
      // The tests load no stylesheet, so the dialog has no exit animation and
      // unmounts at once. This one keeps a closed dialog mounted (Radix waits
      // for its animation to end), with the focus where it was, as the app's
      // own fade-out does for 200 ms.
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

      it('ignores Enter on Save after Escape', async () => {
        route = (method, _path, body) => {
          if (method === 'PUT') return { status: 200, body: { ...filled, ...(body as object) } };
        };
        await renderList([filled]);
        await openEdit('2026-01-10');
        await page.getByRole('radio', { name: 'Tossed' }).click();
        (saveButton().element() as HTMLElement).focus();

        await userEvent.keyboard('{Escape}');
        // Still mounted, closing, and Save still has the focus.
        const closing = document.querySelector("[data-slot='dialog-content']");
        expect(closing?.getAttribute('data-state')).toBe('closed');
        expect(document.activeElement?.textContent).toBe('Save');
        await userEvent.keyboard('{Enter}');
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(writes()).toEqual([]);
        expect(toast.success).not.toHaveBeenCalled();
      });

      it('ignores Enter on Save anyway after Escape', async () => {
        route = (method, _path, body) => {
          if (method === 'POST') return { status: 200, body: { postmarkdate: 'Too soon' } };
          if (method === 'PUT') return { status: 200, body: { ...tossed, ...(body as object) } };
        };
        await renderList([tossed]);
        await openEdit('2026-01-12');
        await page.getByRole('radio', { name: 'Filled' }).click();
        await saveButton().click();
        const saveAnyway = page.getByRole('button', { name: 'Save anyway' });
        (saveAnyway.element() as HTMLElement).focus();

        await userEvent.keyboard('{Escape}');
        expect(document.activeElement?.textContent).toBe('Save anyway');
        await userEvent.keyboard('{Enter}');
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(writes().map(({ method }) => method)).toEqual(['POST']);
        expect(toast.success).not.toHaveBeenCalled();
      });
    });

    it("can't be dismissed once the save is sent, until its outcome is known", async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const put = later();
      route = (method) => (method === 'PUT' ? put.promise : undefined);
      await renderList([filled]);
      await openEdit('2026-01-10');
      await page.getByRole('radio', { name: 'Tossed' }).click();
      await saveButton().click();
      await expect.element(page.getByRole('button', { name: 'Saving...' })).toHaveFocus();

      await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      for (const [name, dismiss] of dismissals) {
        if (name !== 'Cancel') await dismiss();
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect.element(page.getByRole('dialog', { name: 'Edit Request' })).toBeVisible();

      put.resolve({ status: 409, body: { detail: BOOKS_RECORDED } });
      await expect.element(page.getByText(BOOKS_RECORDED)).toBeInTheDocument();
      await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      await userEvent.keyboard('{Escape}');
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      vi.mocked(console.error).mockRestore();
    });
  });

  it("shows the server's reason for a refusal and stays open", async () => {
    route = (method) => {
      if (method === 'PUT') return { status: 409, body: { detail: BOOKS_RECORDED } };
    };
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderList([filled]);
    await openEdit('2026-01-10');

    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();

    await expect.element(page.getByText(BOOKS_RECORDED)).toBeInTheDocument();
    await expect.element(page.getByRole('dialog', { name: 'Edit Request' })).toBeVisible();
    await expect.element(saveButton()).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("shows the server's reason when the request is gone before the check", async () => {
    route = (method) => {
      if (method === 'POST') return { status: 404, body: { detail: 'Request not found.' } };
    };
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderList([tossed]);
    await openEdit('2026-01-12');

    await page.getByRole('radio', { name: 'Filled' }).click();
    await saveButton().click();

    await expect.element(page.getByText('Request not found.')).toBeInTheDocument();
    expect(writes().map(({ method }) => method)).toEqual(['POST']);
    consoleSpy.mockRestore();
  });

  it("closes an open editor when the list becomes another inmate's", async () => {
    // Another inmate's page, e.g. reached with the browser's back button,
    // whose request has the same index (and here the same postmark).
    const other: Request = { ...filled, code: 'TEX-67890-1' };
    const screen = await render(
      <QueryWrapper>
        <RequestList requests={[filled]} jurisdiction="Texas" inmateId={12345} />
      </QueryWrapper>
    );
    await openEdit('2026-01-10');

    await screen.rerender(
      <QueryWrapper>
        <RequestList requests={[other]} jurisdiction="Texas" inmateId={67890} />
      </QueryWrapper>
    );

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await openEdit('2026-01-10');
    await page.getByRole('radio', { name: 'Tossed' }).click();
    route = (method, _path, body) => {
      if (method === 'PUT') return { status: 200, body: { ...other, ...(body as object) } };
    };
    await saveButton().click();
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(writes().map(({ path }) => path)).toEqual(['/api/requests/TEX-67890-1']);
  });

  describe('a failed save', () => {
    const GENERIC = 'The request could not be saved. Try again.';
    const DELETED = 'This request was deleted, probably at another station.';
    const UNCONFIRMED =
      "The save couldn't be confirmed. Check the request in the list before trying again.";
    let loads: number;

    // The inmate page's list, from the inmate query a failed save may
    // reload: the reload gives `reloaded`, the request gone by default.
    async function renderInmate(requests: Request[], reloaded: Request[] = []) {
      loads = 0;
      function InmateRequests() {
        const { data } = useQuery({
          queryKey: ['inmates', 'Texas', 12345],
          queryFn: () => {
            loads += 1;
            return { requests: loads === 1 ? requests : reloaded };
          },
        });
        return data ? (
          <RequestList requests={data.requests} jurisdiction="Texas" inmateId={12345} />
        ) : null;
      }
      await render(
        <QueryWrapper>
          <InmateRequests />
        </QueryWrapper>
      );
    }

    async function tossFilled(answer: () => Answer | Response, reloaded: Request[] = []) {
      route = (method) => (method === 'PUT' ? answer() : undefined);
      await renderInmate([filled], reloaded);
      await openEdit('2026-01-10');
      await page.getByRole('radio', { name: 'Tossed' }).click();
      await saveButton().click();
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.mocked(console.error).mockRestore();
    });

    it("says a save answered by a 502 couldn't be confirmed, and reloads the list", async () => {
      // The backend saved it, but the proxy lost the answer.
      const saved: Request = { ...filled, action: 'Tossed' };
      await tossFilled(
        () =>
          new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          }),
        [saved]
      );

      await expect.element(page.getByRole('dialog').getByText(UNCONFIRMED)).toBeInTheDocument();
      await expect.element(page.getByText(/Bad Gateway/)).not.toBeInTheDocument();
      await expect.poll(() => loads).toBe(2);
    });

    it("shows a generic message for a 422's field errors, not their JSON", async () => {
      const detail = [{ loc: ['body', 'date_postmarked'], msg: 'Must be a date as YYYY-MM-DD.' }];
      await tossFilled(() => ({ status: 422, body: { detail } }));

      await expect.element(page.getByRole('dialog').getByText(GENERIC)).toBeInTheDocument();
      await expect.element(page.getByText(/YYYY-MM-DD/)).not.toBeInTheDocument();
      expect(loads).toBe(1);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("says a save without an answer couldn't be confirmed, and reloads the list", async () => {
      // It was saved: the reloaded list shows the request tossed.
      const saved: Request = { ...filled, action: 'Tossed' };
      await tossFilled(() => {
        throw new TypeError('NetworkError when attempting to fetch resource.');
      }, [saved]);

      await expect.element(page.getByRole('dialog').getByText(UNCONFIRMED)).toBeInTheDocument();
      await expect.poll(() => loads).toBe(2);
      // Behind the still open dialog, so hidden from the accessibility tree.
      const row = page.getByRole('row', { name: /2026-01-10/, includeHidden: true });
      await expect
        .element(row.getByRole('cell', { name: 'Tossed', includeHidden: true }))
        .toBeInTheDocument();
    });

    // Offline, fetch fails without an answer. The list loads first: react-query
    // would hold its own load too.
    const offline = () => {
      throw new TypeError('NetworkError when attempting to fetch resource.');
    };

    it('fails at once while the browser is offline, instead of saving on reconnect', async () => {
      route = (method) => (method === 'PUT' ? offline() : undefined);
      await renderInmate([filled], [filled]);
      await openEdit('2026-01-10');
      await page.getByRole('radio', { name: 'Tossed' }).click();
      onlineManager.setOnline(false);
      try {
        await saveButton().click();

        await expect.element(page.getByRole('dialog').getByText(UNCONFIRMED)).toBeInTheDocument();
        expect(writes().map(({ method }) => method)).toEqual(['PUT']);
        await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      } finally {
        onlineManager.setOnline(true);
      }
      // Nothing held back is sent on reconnect.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(writes().map(({ method }) => method)).toEqual(['PUT']);
    });

    it('checks for warnings at once while the browser is offline', async () => {
      route = (method) => (method === 'POST' ? offline() : undefined);
      await renderInmate([tossed], [tossed]);
      await openEdit('2026-01-12');
      await page.getByRole('radio', { name: 'Filled' }).click();
      onlineManager.setOnline(false);
      try {
        await saveButton().click();

        await expect.element(page.getByRole('dialog').getByText(GENERIC)).toBeInTheDocument();
        expect(writes().map(({ method }) => method)).toEqual(['POST']);
      } finally {
        onlineManager.setOnline(true);
      }
    });

    it('reloads the list when the request was deleted elsewhere', async () => {
      await tossFilled(() => ({ status: 404, body: { detail: 'Request not found.' } }));

      // The reloaded list no longer has the row, so its editor goes too; a
      // toast says why.
      await expect.poll(() => loads).toBe(2);
      await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
      await expect.element(page.getByRole('row', { name: /2026-01-10/ })).not.toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(DELETED);
    });

    it('reloads the list when the request is gone before the check', async () => {
      route = (method) =>
        method === 'POST' ? { status: 404, body: { detail: 'Request not found.' } } : undefined;
      await renderInmate([tossed]);
      await openEdit('2026-01-12');
      await page.getByRole('radio', { name: 'Filled' }).click();
      await saveButton().click();

      await expect.poll(() => loads).toBe(2);
      expect(writes().map(({ method }) => method)).toEqual(['POST']);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(DELETED);
    });
  });

  it("offers no day after today in the server's zone", async () => {
    await renderList([{ ...filled, date_processed: '2026-01-15' }]);
    await openEdit('2026-01-10');

    await dateButton().click();
    await expect.element(day('15th')).toBeEnabled();
    await expect.element(day('16th')).toBeDisabled();
    await expect.element(page.getByRole('button', { name: /next month/i })).toBeDisabled();
  });

  it('refuses to save a postmark date after today', async () => {
    // Recorded with a future date before the create form refused one.
    const future: Request = { ...filled, date_postmarked: '2026-01-16' };
    await renderList([future]);
    await openEdit('2026-01-16');

    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();

    await expect
      .element(page.getByText("The postmark date can't be in the future."))
      .toBeInTheDocument();
    expect(writes()).toEqual([]);

    // Picking a valid date clears the message.
    await dateButton().click();
    await day('14th').click();
    await expect
      .element(page.getByText("The postmark date can't be in the future."))
      .not.toBeInTheDocument();
  });

  it('offers no day after the day the request was processed', async () => {
    await renderList([filled]);
    await openEdit('2026-01-10');

    await dateButton().click();
    await expect.element(day('14th')).toBeEnabled();
    await expect.element(day('15th')).toBeDisabled();
  });

  it('refuses a postmark after the processed day, naming it, and lets it be fixed', async () => {
    const AFTER_PROCESSED =
      "The postmark date can't be after the day the request was processed, 2026-01-14.";
    // Recorded with a postmark after its processed day.
    const late: Request = { ...filled, date_postmarked: '2026-01-15' };
    route = (method, _path, body) => {
      if (method === 'PUT') return { status: 200, body: { ...late, ...(body as object) } };
    };
    await renderList([late]);
    await openEdit('2026-01-15');

    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();

    await expect.element(page.getByText(AFTER_PROCESSED)).toBeInTheDocument();
    expect(writes()).toEqual([]);

    await dateButton().click();
    await day('13th').click();
    await expect.element(page.getByText(AFTER_PROCESSED)).not.toBeInTheDocument();
    await saveButton().click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/api/requests/TEX-12345-1',
        body: { date_postmarked: '2026-01-13', action: 'Tossed' },
      },
    ]);
  });

  it('offers days up to today for a tossed request made filled, processed again today', async () => {
    await renderList([tossed]);
    await openEdit('2026-01-12');

    await dateButton().click();
    await expect.element(day('15th')).toBeDisabled();
    await userEvent.keyboard('{Escape}');

    await page.getByRole('radio', { name: 'Filled' }).click();
    await dateButton().click();
    await expect.element(day('15th')).toBeEnabled();
    await expect.element(day('16th')).toBeDisabled();
    await day('15th').click();

    // Tossed again, the processed day bounds it once more.
    const afterProcessed = page.getByText(
      "The postmark date can't be after the day the request was processed, 2026-01-14."
    );
    await page.getByRole('radio', { name: 'Tossed' }).click();
    await saveButton().click();
    await expect.element(afterProcessed).toBeInTheDocument();
    expect(writes()).toEqual([]);

    // Filled once more, the day is good again: the message goes.
    await page.getByRole('radio', { name: 'Filled' }).click();
    await expect.element(afterProcessed).not.toBeInTheDocument();
  });

  it('picks a day by keyboard without saving, and returns focus to Edit on Escape', async () => {
    await renderList([filled]);
    const edit = page.getByRole('button', { name: 'Edit request' });
    await edit.click();

    // The date button has the focus as the dialog opens; Enter opens the
    // calendar on the request's month, and Tab moves past the month buttons
    // (next is disabled: no later month) to the request's day.
    await expect.element(dateButton()).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect.element(page.getByRole('button', { name: /previous month/i })).toHaveFocus();
    await userEvent.keyboard('{Tab}');
    await expect.element(day('10th')).toHaveFocus();

    await userEvent.keyboard('{ArrowLeft}{Enter}');
    await expect.element(dateButton()).toHaveTextContent('2026-01-09');
    await expect.element(dateButton()).toHaveFocus();
    await expect.element(day('9th')).not.toBeInTheDocument();

    // Enter again reopens the calendar; it doesn't save.
    await userEvent.keyboard('{Enter}');
    await expect.element(day('9th')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await expect.element(dateButton()).toHaveFocus();
    expect(writes()).toEqual([]);

    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(edit).toHaveFocus();
  });

  it('focuses the Print Label button of a tossed request saved as filled', async () => {
    let loads = 0;
    route = (method, _path, body) => {
      if (method === 'POST') return { status: 200, body: {} };
      if (method === 'PUT') return { status: 200, body: { ...tossed, ...(body as object) } };
    };
    // The inmate page's list, from the inmate query the save updates. Only
    // the first load answers: the button must come from the saved request
    // put in the cache, not from the reload, which never comes back here.
    function InmateRequests() {
      const { data } = useQuery({
        queryKey: ['inmates', 'Texas', 12345],
        queryFn: () => {
          loads += 1;
          return loads === 1 ? { requests: [tossed] } : new Promise<never>(() => {});
        },
      });
      return data ? (
        <RequestList requests={data.requests} jurisdiction="Texas" inmateId={12345} />
      ) : null;
    }
    await render(
      <QueryWrapper>
        <InmateRequests />
      </QueryWrapper>
    );
    await openEdit('2026-01-12');

    await page.getByRole('radio', { name: 'Filled' }).click();
    await saveButton().click();

    await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
    await expect.element(page.getByRole('button', { name: 'Print request label' })).toHaveFocus();
    expect(loads).toBe(2);
  });
});

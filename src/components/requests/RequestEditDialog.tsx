import { useEffect, useId, useRef, useState } from 'react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { Calendar as CalendarIcon, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  writeMayHaveLanded,
  useServerTimeZone,
  useUpdateRequest,
  useValidateRequestUpdate,
} from '@/hooks';
import { ApiError, refusalReason } from '@/lib/api/client';
import { calendarDate, todayDateInTimeZone, todayInTimeZone } from '@/lib/serverDate';
import type {
  Action,
  Jurisdiction,
  Request,
  RequestUpdate,
  RequestValidationWarnings,
} from '@/types';
import { RequestWarningList } from './RequestWarningList';

const ACTIONS: Action[] = ['Filled', 'Tossed'];

const FUTURE_POSTMARK_MESSAGE = "The postmark date can't be in the future.";

function afterProcessedMessage(processed: string): string {
  return `The postmark date can't be after the day the request was processed, ${processed}.`;
}

/**
 * The last day (`yyyy-MM-dd`) a request saved with `action` can be
 * postmarked: today, and not after the day it was processed. At intake both
 * are at most today, but an edit days later mustn't move the postmark past
 * the processed day. A Tossed request saved as Filled is processed again on
 * the day of the save (the server sets it), so only today bounds it.
 */
function lastPostmarkDay(original: Request, action: Action, today: string): string {
  if (original.action === 'Tossed' && action === 'Filled') return today;
  return original.date_processed < today ? original.date_processed : today;
}

const SAVE_FAILED_MESSAGE = 'The request could not be saved. Try again.';

const SAVE_UNCONFIRMED_MESSAGE =
  "The save couldn't be confirmed. Check the request in the list before trying again.";

const DELETED_MESSAGE = 'This request was deleted, probably at another station.';

/**
 * Say so in a toast when the request is gone (404): the list reloads without
 * its row (useUpdateRequest, useValidateRequestUpdate), taking this dialog
 * and its message with it.
 */
function announceIfDeleted(error: unknown) {
  if (error instanceof ApiError && error.status === 404) toast.error(DELETED_MESSAGE);
}

/**
 * Why a call failed: the server's own reason for a refusal (a 409 when the
 * package has books, a 404 when the request is gone), else a generic one.
 * A 5xx or a 422 has no reason a volunteer can act on (`refusalReason`).
 */
function errorMessage(error: unknown): string {
  return refusalReason(error) ?? SAVE_FAILED_MESSAGE;
}

interface RequestEditDialogProps {
  request: Request;
  jurisdiction: Jurisdiction;
  inmateId: number;
  /** The row's Print Label button, if it has one now. */
  printButton?: () => HTMLElement | undefined;
}

/**
 * A request row's Edit button and the dialog it opens, to correct the
 * postmark date or action in place. Deleting and recreating the request
 * instead would give it a new code and orphan the label already printed.
 */
export function RequestEditDialog({
  request,
  jurisdiction,
  inmateId,
  printButton,
}: RequestEditDialogProps) {
  const [open, setOpen] = useState(false);
  // One per opening, aborted when it is dismissed or the row goes away: the
  // form checks it after every wait, so a dismissed opening never goes on to
  // save and its late answers touch nothing. The form is keyed by it, so
  // each opening starts afresh, even one during the closing animation.
  const [opening, setOpening] = useState(() => ({ key: 0, controller: new AbortController() }));
  // Set while a save's PUT is in flight: until its outcome is known the
  // dialog can't be dismissed (Escape, outside click, Cancel, the X). A ref,
  // so a dismissal right after the PUT is sent sees it before a re-render.
  const saving = useRef(false);
  // A tossed request saved as filled now has a label to print: on close,
  // focus goes to its Print Label button, as after creating a filled one,
  // instead of back to Edit.
  const focusPrintButton = useRef(false);

  useEffect(() => {
    const { controller } = opening;
    return () => controller.abort();
  }, [opening]);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      focusPrintButton.current = false;
      setOpening({ key: opening.key + 1, controller: new AbortController() });
      setOpen(true);
    } else if (!saving.current) {
      opening.controller.abort();
      setOpen(false);
    }
  };

  const handleSaving = (inFlight: boolean) => {
    saving.current = inFlight;
  };

  const handleSaved = (before: Request, after: Request) => {
    focusPrintButton.current = before.action === 'Tossed' && after.action === 'Filled';
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          aria-label="Edit request"
        >
          <Pencil className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (!focusPrintButton.current) return;
          focusPrintButton.current = false;
          const button = printButton?.();
          if (!button) return;
          event.preventDefault();
          button.focus();
        }}
      >
        {/* Mounted only while open, so each opening starts from the request
            as the list shows it. */}
        <RequestEditForm
          key={opening.key}
          request={request}
          jurisdiction={jurisdiction}
          inmateId={inmateId}
          signal={opening.controller.signal}
          onSaving={handleSaving}
          onSaved={handleSaved}
          onCancel={() => handleOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function RequestEditForm({
  request,
  jurisdiction,
  inmateId,
  signal,
  onSaving,
  onSaved,
  onCancel,
}: {
  request: Request;
  jurisdiction: Jurisdiction;
  inmateId: number;
  /** Aborted when this opening is dismissed: what is in flight then stops. */
  signal: AbortSignal;
  /** Called with true as the PUT is sent and false once its outcome is known. */
  onSaving: (inFlight: boolean) => void;
  /** Called with the request as the dialog opened on it, and as saved. */
  onSaved: (before: Request, after: Request) => void;
  onCancel: () => void;
}) {
  // The request as it was when the dialog opened: Save stays off until
  // something differs from it, even if the list reloads meanwhile.
  const [original] = useState(request);
  // The day picked in the calendar, if any. Until one is, the postmark is the
  // request's own text, sent back verbatim by an edit of the action alone: a
  // round trip through a Date could change an unusual stored value.
  const [picked, setPicked] = useState<Date | null>(null);
  const [action, setAction] = useState<Action>(original.action);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [dateError, setDateError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The warnings found for a submission, with the payload they are for:
  // "Save anyway" saves exactly that payload.
  const [warned, setWarned] = useState<{
    warnings: RequestValidationWarnings;
    payload: RequestUpdate;
  } | null>(null);
  // A submission in flight: its warnings being checked, or its PUT sent. The
  // date and action are locked meanwhile, so the form shows what is saved.
  const [phase, setPhase] = useState<'idle' | 'checking' | 'saving'>('idle');
  // The same, set before any await: the guard against a second press, which
  // the state would only show at the next render.
  const submitting = useRef(false);
  // Back from the warnings, focus returns to Save, where the volunteer was.
  const [backFromWarnings, setBackFromWarnings] = useState(false);

  const id = useId();
  const dateLabelId = `${id}-date-label`;
  const dateButtonId = `${id}-date`;

  // "Today" is the server's date, as in the create form: no postmark date
  // after it can be picked or saved.
  const timeZone = useServerTimeZone();
  const today = todayDateInTimeZone(timeZone);
  const lastDay = calendarDate(lastPostmarkDay(original, action, todayInTimeZone(timeZone)));

  const updateMutation = useUpdateRequest(jurisdiction, inmateId);
  const validateMutation = useValidateRequestUpdate(jurisdiction, inmateId);

  const update: RequestUpdate = {
    date_postmarked: picked ? format(picked, 'yyyy-MM-dd') : original.date_postmarked,
    action,
  };
  const calendarDay = picked ?? calendarDate(original.date_postmarked);
  const changed =
    update.date_postmarked !== original.date_postmarked || update.action !== original.action;

  // The calendar disables later days, but a date can still be too late when
  // saved (the server's zone arrived after it was picked, the action changed
  // after it, or the request was recorded with one before these checks
  // existed), so every save checks. A future date has its own message.
  const refuseLatePostmark = (payload: RequestUpdate) => {
    const todayText = todayInTimeZone(timeZone);
    const { date_postmarked: postmark } = payload;
    if (postmark > todayText) {
      setDateError(FUTURE_POSTMARK_MESSAGE);
    } else if (postmark > lastPostmarkDay(original, payload.action, todayText)) {
      setDateError(afterProcessedMessage(original.date_processed));
    } else {
      return false;
    }
    return true;
  };

  const save = async (payload: RequestUpdate) => {
    // The last check before the PUT is sent: a dismissed opening never saves.
    if (signal.aborted) return;
    setPhase('saving');
    onSaving(true);
    try {
      const saved = await updateMutation.mutateAsync({ code: original.code, data: payload });
      onSaving(false);
      if (signal.aborted) return;
      toast.success('Request updated');
      onSaved(original, saved);
    } catch (err) {
      onSaving(false);
      if (signal.aborted) return;
      // Unexpected failures (5xx) are reported by the query client; a
      // refusal is the volunteer's to read, so the dialog stays open on it.
      // Without an answer, or with a 5xx, the edit may have been saved: the
      // list reloads (useUpdateRequest) and the volunteer checks it before
      // trying again.
      console.error('Failed to update request:', err);
      announceIfDeleted(err);
      setError(writeMayHaveLanded(err) ? SAVE_UNCONFIRMED_MESSAGE : errorMessage(err));
    }
  };

  // A dismissed opening's form is left as it is: it is closing.
  const finish = () => {
    submitting.current = false;
    if (!signal.aborted) setPhase('idle');
  };

  // Save is disabled only when nothing changed: disabling it while a save is
  // in flight would drop its keyboard focus, so a second press is ignored here.
  // So is a press once the dialog is dismissed: the form stays mounted, with
  // the focus, during the closing animation. The payload is fixed now: the
  // check, its warnings and the save all use it.
  const handleSave = async () => {
    if (signal.aborted || !changed || submitting.current) return;
    const payload = update;
    if (refuseLatePostmark(payload)) return;
    submitting.current = true;
    setError(null);

    try {
      // As in the create form, only a Filled request is checked for warnings.
      if (payload.action === 'Filled') {
        setPhase('checking');
        let found: RequestValidationWarnings;
        try {
          found = await validateMutation.mutateAsync({ code: original.code, data: payload });
        } catch (err) {
          if (signal.aborted) return;
          console.error('Failed to validate request:', err);
          announceIfDeleted(err);
          setError(errorMessage(err));
          return;
        }
        // Dismissed while checking: nothing more, and above all no save.
        if (signal.aborted) return;
        if (found.entry_age || found.release || found.postmarkdate) {
          setWarned({ warnings: found, payload });
          return;
        }
      }
      await save(payload);
    } finally {
      finish();
    }
  };

  const handleSaveAnyway = async () => {
    if (signal.aborted || !warned || submitting.current) return;
    const { payload } = warned;
    if (refuseLatePostmark(payload)) {
      setWarned(null);
      return;
    }
    submitting.current = true;
    setError(null);
    try {
      await save(payload);
    } finally {
      finish();
    }
  };

  const handleGoBack = () => {
    setError(null);
    setWarned(null);
    setBackFromWarnings(true);
  };

  const errorAlert = error && (
    <Alert variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );

  if (warned) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Warnings Detected</DialogTitle>
          <DialogDescription>
            The following warnings were detected for this request:
          </DialogDescription>
        </DialogHeader>

        <RequestWarningList warnings={warned.warnings} />
        {errorAlert}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={handleSaveAnyway}>
            {phase === 'saving' ? 'Saving...' : 'Save anyway'}
          </Button>
          {/* Going back is the safer default, as "Change to Toss" is in the
              create form: it has both the focus and the primary styling, so
              Enter and the look agree. Not once the save is sent. */}
          <Button type="button" onClick={handleGoBack} disabled={phase === 'saving'} autoFocus>
            Go back
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit Request</DialogTitle>
        <DialogDescription>
          Correct the postmark date or the action. The request keeps its code, so a label already
          printed for it stays good.
        </DialogDescription>
      </DialogHeader>

      {errorAlert}

      <div className="space-y-1">
        <Label id={dateLabelId} className="font-semibold">
          USPS postmark date
        </Label>
        <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
          <PopoverTrigger asChild>
            <Button
              id={dateButtonId}
              type="button"
              variant="outline"
              size="sm"
              className="w-full justify-start text-left font-normal"
              aria-labelledby={`${dateLabelId} ${dateButtonId}`}
              disabled={phase !== 'idle'}
            >
              <CalendarIcon className="mr-1 h-4 w-4" />
              {update.date_postmarked}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0">
            {/* Picking a day closes the calendar and returns focus to the date
                button, so the Enter that picked it can't also save. */}
            <Calendar
              mode="single"
              selected={calendarDay}
              defaultMonth={calendarDay}
              onSelect={(day) => {
                setCalendarOpen(false);
                if (!day) return;
                setDateError(null);
                setPicked(day);
              }}
              today={today}
              disabled={{ after: lastDay }}
              endMonth={lastDay}
            />
          </PopoverContent>
        </Popover>
        {dateError && (
          <p role="alert" className="text-sm text-red-500">
            {dateError}
          </p>
        )}
      </div>

      <fieldset disabled={phase !== 'idle'}>
        <legend className="mb-2 text-sm font-semibold">Action</legend>
        <div className="flex gap-6">
          {ACTIONS.map((option) => (
            <div key={option} className="flex items-center gap-2">
              <input
                id={`${id}-action-${option}`}
                type="radio"
                name={`${id}-action`}
                value={option}
                checked={action === option}
                onChange={() => {
                  // The date's limit depends on the action: a message about
                  // the old one may no longer hold, and Save checks again.
                  setAction(option);
                  setDateError(null);
                }}
                className="h-4 w-4"
              />
              <Label htmlFor={`${id}-action-${option}`} className="font-normal">
                {option}
              </Label>
            </div>
          ))}
        </div>
      </fieldset>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={phase === 'saving'}>
          Cancel
        </Button>
        <Button type="button" onClick={handleSave} disabled={!changed} autoFocus={backFromWarnings}>
          {phase === 'saving' ? 'Saving...' : phase === 'checking' ? 'Checking...' : 'Save'}
        </Button>
      </DialogFooter>
    </>
  );
}

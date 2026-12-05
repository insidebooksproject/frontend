import type { Action } from './common';

export interface Request {
  index: number;
  /** Label text identifying the request, e.g. "TEX-1234567-2". Opaque: never build or parse it. */
  code: string;
  date_processed: string;
  date_postmarked: string;
  action: Action;
}

export interface RequestCreate {
  date_processed: string;
  date_postmarked: string;
  action: Action;
}

/** A request's correction: `date_processed` is when it was recorded, so it stays. */
export interface RequestUpdate {
  date_postmarked: string;
  action: Action;
}

export interface InmateWarnings {
  entry_age?: string;
  release?: string;
}

export interface RequestValidationWarnings {
  entry_age?: string;
  release?: string;
  postmarkdate?: string;
}

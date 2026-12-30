export const ERROR_CODES = [
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'INVALID_SKILL',
  'VALIDATION_ERROR',
  'NO_EVENT_STORE',
  'RUNTIME_ERROR',
  'USAGE_ERROR',
  'UNKNOWN',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class AxiError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode,
    readonly suggestions: string[] = []
  ) {
    super(message);
    this.name = 'AxiError';
  }
}

/** Exit code of `emit` when the run did not accept the signal, so scripts can tell a refusal from an error (#159). */
export const REFUSED_EXIT_CODE = 3;

export function exitCodeForError(code: ErrorCode): number {
  switch (code) {
    case 'NOT_FOUND':
    case 'ALREADY_EXISTS':
    case 'INVALID_SKILL':
    case 'VALIDATION_ERROR':
    case 'NO_EVENT_STORE':
      return 1;
    case 'USAGE_ERROR':
      return 2;
    default:
      return 1;
  }
}

/** An event store that cannot be opened: the message already names the store path, the hint is the recovery command. */
export function storeOpenError(err: unknown): AxiError | null {
  if ((err as { code?: unknown } | null)?.code !== 'EVENT_STORE_OPEN_FAILED') return null;
  const { message, recovery } = err as Error & { recovery?: string };
  return new AxiError(message, 'RUNTIME_ERROR', recovery ? [recovery] : []);
}

export function mapRuntimeError(err: unknown): AxiError {
  if (err instanceof AxiError) return err;
  const storeError = storeOpenError(err);
  if (storeError) return storeError;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('not found')) return new AxiError(msg, 'NOT_FOUND');
  if (msg.includes('already exists')) return new AxiError(msg, 'ALREADY_EXISTS');
  return new AxiError(msg, 'UNKNOWN');
}


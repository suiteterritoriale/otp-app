// Core modules turn the errors of lower layers into their own error types.
// Anything else (a TypeError, a bug) must propagate unchanged.

type ErrorClass = abstract new (...args: never[]) => Error;

/** Rethrows `error` unless it is an instance of one of `expected`. */
export function rethrowUnless(error: unknown, ...expected: ErrorClass[]): void {
  if (!expected.some((type) => error instanceof type)) throw error;
}
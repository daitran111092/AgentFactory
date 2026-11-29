export class AppError extends Error {
  /** `extra` is merged into the JSON error body (e.g. the current mtime on a 409 conflict). */
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}

/** Shorthand for a 400 AppError — shared by every HTTP route module. */
export const bad = (message: string): AppError => new AppError(400, message);

/** Narrows a JSON request body to a plain object (never an array or primitive) for safe field access. */
export const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});

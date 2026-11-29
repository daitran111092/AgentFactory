export class AppError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Shorthand for a 400 AppError — shared by every HTTP route module. */
export const bad = (message: string): AppError => new AppError(400, message);

/** Narrows a JSON request body to a plain object (never an array or primitive) for safe field access. */
export const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});

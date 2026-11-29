import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const unauthorized = () => new AppError(401, 'SESSION_REQUIRED', 'Your guest session has expired.');
export const forbidden = () => new AppError(403, 'ROOM_REQUIRED', 'Join the Junction to continue.');
export function problem(error: unknown) {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) return new AppError(400, 'INVALID_INPUT', error.issues[0]?.message ?? 'Invalid input.');
  if (error instanceof SyntaxError && 'status' in error) return new AppError(400, 'INVALID_JSON', 'Invalid JSON request.');
  if (error instanceof Error && 'status' in error && error.status === 413) return new AppError(413, 'BODY_TOO_LARGE', 'The upload is too large.');
  if (error instanceof Error && error.name === 'MongoServerSelectionError') return new AppError(503, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable.');
  return new AppError(500, 'INTERNAL_ERROR', 'The server could not complete this request.');
}

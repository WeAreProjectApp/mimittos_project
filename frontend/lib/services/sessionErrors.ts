/** Only an answer from the server ends a session: a cut, an overload or a request limit does not. */
const SESSION_ENDED_STATUSES = [400, 401, 403];

export const endsSession = (error: unknown): boolean => {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status !== undefined && SESSION_ENDED_STATUSES.includes(status);
};

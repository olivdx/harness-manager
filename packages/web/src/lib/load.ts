import { notFound } from "next/navigation";
import { ApiError, ApiUnreachableError } from "./api";

/** What a page shows inline (components/ui/ApiNotice) instead of Next's error page. */
export type ApiProblem = ApiUnreachableError | ApiError;

export const isApiProblem = (v: unknown): v is ApiProblem => v instanceof ApiUnreachableError || v instanceof ApiError;

/**
 * Awaits a page's or layout's API calls. A 404 means the repo in the URL does not exist, so it
 * calls notFound() (pass `notFoundOn404: false` where no URL id is involved). Any other API problem
 * (unreachable, 503 when Postgres is down…) comes back as a value for <ApiNotice>; anything else
 * is a bug and is rethrown.
 */
export async function load<T>(calls: Promise<T>, { notFoundOn404 = true } = {}): Promise<T | ApiProblem> {
  try {
    return await calls;
  } catch (e) {
    if (notFoundOn404 && e instanceof ApiError && e.status === 404) notFound();
    if (isApiProblem(e)) return e;
    throw e;
  }
}

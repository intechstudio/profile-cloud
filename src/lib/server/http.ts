import { json } from "@sveltejs/kit";
import type { z } from "zod";

// Every failure of the API answers { error }, with details where they help.
export function failure(
  status: number,
  error: string,
  details?: Record<string, unknown>,
) {
  return json({ error, ...details }, { status });
}

export const signInNeeded = () => failure(401, "sign-in needed");
export const notFound = () => failure(404, "not found");

// The JSON body checked against schema, or the 400 or 413 to answer.
export async function readBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
): Promise<{ data: z.infer<T> } | { response: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    // adapter-node fails the stream of a body over BODY_SIZE_LIMIT with an
    // error that carries status 413.
    if ((error as { status?: unknown })?.status === 413) {
      return { response: failure(413, "the body is too large") };
    }
    return { response: failure(400, "the body is not JSON") };
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    return {
      response: failure(400, "invalid body", {
        issues: result.error.issues,
      }),
    };
  }
  return { data: result.data };
}

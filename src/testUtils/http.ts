/** Returns a fetch call's request body, failing clearly if it is not a string (e.g. JSON). */
export function requestBodyText(init: RequestInit | undefined): string {
  const body = init?.body;
  if (typeof body !== 'string') {
    throw new Error('Expected a string request body');
  }
  return body;
}

// Small shared helpers for answers built by the program.

export interface HttpReply {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array;
}

export function jsonReply(
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): HttpReply {
  return {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  };
}

/** Answers with JSON text that is already written out (the saved file is sent as stored). */
export function rawJsonReply(status: number, text: string): HttpReply {
  return {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
    body: text,
  };
}

export function errorReply(status: number, kind: string, message: string): HttpReply {
  return jsonReply(status, { kind, message });
}

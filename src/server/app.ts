// Server (SD1, RD4, RD6): node:http bound to 127.0.0.1, host check and router, one catch-all
// error handler, and a plain one-line failure when it cannot listen.

import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { HOST, readPort } from './config.js';
import { MAX_CLAUDE_REQUEST_BYTES } from './claudeHandler.js';
import { MAX_SAVED_BYTES } from './savedLookupsStore.js';
import { errorReply } from './http.js';
import type { HttpReply } from './http.js';
import { MAX_LINK_REQUEST_BYTES } from './linkItemsHandler.js';
import { CLAUDE_ROUTE_PATH, LINK_ITEMS_PATH, route } from './router.js';
import type { RouterDeps } from './router.js';

export type AppDeps = Omit<RouterDeps, 'port'>;

export interface RunningServer {
  server: Server;
  port: number;
  address: string;
}

function send(res: import('node:http').ServerResponse, reply: HttpReply): void {
  res.writeHead(reply.status, reply.headers);
  res.end(reply.body);
}

/**
 * U7 (SD4): 64 KB for the Claude request; U2 (SD11a): 4 KB for the link request; the existing
 * limit for every other body.
 */
export function bodyLimitFor(url: string | undefined): number {
  try {
    const pathname = new URL(url ?? '/', 'http://localhost').pathname;
    if (pathname === LINK_ITEMS_PATH) return MAX_LINK_REQUEST_BYTES;
    return pathname === CLAUDE_ROUTE_PATH ? MAX_CLAUDE_REQUEST_BYTES : MAX_SAVED_BYTES;
  } catch {
    return MAX_SAVED_BYTES;
  }
}

/** Reads a PUT or POST body, keeping nothing past the limit (SC2). */
function readBody(
  req: IncomingMessage,
  limit: number,
): Promise<{ body: string; tooLarge: boolean }> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () =>
      resolveBody({ body: tooLarge ? '' : Buffer.concat(chunks).toString('utf8'), tooLarge }),
    );
    req.on('error', rejectBody);
  });
}

export function createAppServer(
  port: number,
  deps: AppDeps,
  onError: (line: string) => void,
): Server {
  return createServer((req, res) => {
    const method = req.method ?? 'GET';
    // U7 (SD6): fires when the page goes away (Cancel, reload, its own limit) before the answer.
    const closed = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) closed.abort();
    });
    const hasBody = method === 'PUT' || method === 'POST';
    (hasBody
      ? readBody(req, bodyLimitFor(req.url))
      : Promise.resolve({ body: '', tooLarge: false })
    )
      .then(({ body, tooLarge }) =>
        route(
          {
            method,
            url: req.url ?? '/',
            host: req.headers.host,
            contentType: req.headers['content-type'],
            body,
            bodyTooLarge: tooLarge,
            signal: closed.signal,
            // U2 (SD11a): the link route refuses a foreign Origin.
            origin: req.headers.origin,
          },
          { ...deps, port },
        ),
      )
      .then((reply) => send(res, reply))
      .catch(() => {
        // RD6: one place catches unexpected errors; the process stays up.
        onError('lookup - error 0ms unexpected error in the program');
        send(res, errorReply(500, 'error', 'The program hit an unexpected error'));
      });
  });
}

/** Starts listening. Rejects with one plain line when it cannot (RD4). */
export async function startServer(
  env: Record<string, string | undefined>,
  deps: AppDeps,
  onError: (line: string) => void = (line) => console.error(line),
): Promise<RunningServer> {
  const portResult = readPort(env);
  if (!portResult.ok) throw new Error(portResult.message);
  const { port } = portResult;
  const server = createAppServer(port, deps, onError);
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      rejectListen(
        new Error(
          error.code === 'EADDRINUSE'
            ? `Port ${port} is already in use. Close the other program or set PREBIS_PORT to a different port.`
            : `The program could not start listening on port ${port} (${error.code ?? 'unknown error'}). Set PREBIS_PORT to a different port.`,
        ),
      );
    });
    server.listen(port, HOST, resolveListen);
  });
  return { server, port, address: `http://localhost:${port}/` };
}

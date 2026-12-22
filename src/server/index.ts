// Entry point: `npm start` runs this after the build.

import { fileURLToPath } from 'node:url';
import { startServer } from './app.js';
import { createClaudeHandler } from './claudeHandler.js';
import { findClaude } from './claudeLocator.js';
import { runClaude } from './claudeRunner.js';
import { createLinkItemsHandler } from './linkItemsHandler.js';
import { fetchPage } from './pageFetcher.js';
import { createPlaceResolver } from './placeResolver.js';
import { createSavedLookupsStore } from './savedLookupsStore.js';
import { createTicksStore } from './ticksStore.js';
import { createItemReader } from './wowheadReader.js';
import type { FetchFn } from './config.js';
import { createZoneMemo } from './zoneMemo.js';

process.on('uncaughtException', (error) => {
  console.error(`The program stopped because of an unexpected error: ${error.message}`);
  process.exit(1);
});

try {
  // The project folder (dist/server -> project root); its data folder holds the files.
  const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
  const fetchFn = fetch as unknown as FetchFn;
  // PD8: one zone memo, shared by the item reader and the place resolver.
  const zoneMemo = createZoneMemo({ fetchFn });
  const items = createItemReader({ fetchFn, zoneMemo });
  const running = await startServer(process.env, {
    // C1, BR1.17 to BR1.20: the item feed, with the tooltip as fallback.
    read: (itemId) => items.read(itemId),
    staticRoot: fileURLToPath(new URL('../web', import.meta.url)),
    // C2: data/saved-lookups.json.
    savedLookups: createSavedLookupsStore(projectRoot),
    // C3: data/ticks.json, beside the saved lookups.
    ticks: createTicksStore(projectRoot),
    // U7: the optional Claude Code route builder; `claude.exe` is looked for on each request.
    claude: createClaudeHandler({ locate: () => findClaude(), run: runClaude }),
    // U2 (C8): the link import, with the real page fetcher (node:dns, node:http, node:https).
    linkItems: createLinkItemsHandler({ fetchPage: (link, signal) => fetchPage(link, {}, signal) }),
    // U3 (C9): where each boss is, from Wowhead's search, boss and zone answers.
    places: createPlaceResolver({ fetchFn, zoneMemo }),
  });
  console.log(`Pre-BiS Route Planner is running. Open ${running.address} in your browser.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

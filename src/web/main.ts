// Browser entry point: wires the page controller to the real document and fetch.

import { initPage } from './pageController.js';
import type { PageFetch } from './itemLookup.js';

initPage(document, ((url, init) => fetch(url, init)) as PageFetch);

# Pre-BiS Route Planner: how to run it

A small app that runs on your own PC. You paste your WoW Forever gear set (JSON), it looks each item up on Wowhead, and it shows a numbered route checklist.

## What to install

- Node.js (LTS, version 20 or newer) from https://nodejs.org. Nothing else is needed besides the packages npm installs for you.

## Get the code

Clone the online repository (or download it as a zip) and open a terminal in the project folder. Then:

```
npm install
```

## Start it

```
npm start
```

This builds the app and prints an address (by default http://localhost:8472/). Open it in your browser. To use another port, set `PREBIS_PORT` before starting.

## Use it

1. Paste your gear set JSON into the box.
2. Click **Build route**.
3. The route appears as numbered stops with a checklist of items. Click a stop's heading to open or close it. Under the stops, "Not in the route" lists the crafted and Auction House items, the items with no usable source, and the items that were not found, with a line that adds them all up.
4. The app then finds the dungeon or raid of each boss on Wowhead and saves it in `data/saved-lookups.json`, so each boss is looked up only once. When that is done, the route is built once more, with the bosses of one dungeon or raid next to each other in a box under a header that names it; the buttons are off meanwhile. A boss whose dungeon is not found stays at "Unknown" and is asked again on the next build. **Forget saved lookups** forgets the saved dungeons too.
5. While this runs, the line above the route says "Finding dungeons: 2 of 5". Once a boss's dungeon or raid is found, the boss moves into that dungeon's box. The box's header names the dungeon, its kind and its area, for example "Stratholme (Dungeon), Eastern Plaguelands" (the area is left out when Wowhead gives none), and each boss inside reads just "1. Ramstein the Gorger". A quest or vendor in the same place next to them joins the box as "Quest or vendor". The stop numbers run on through the whole route, and each stop still opens and closes by itself. When every stop in a box is done, its header says "done". A dungeon can show twice, for example over the bosses you have already done, which move down. Stops outside a box (a boss whose dungeon was not found, a quest or vendor on its own, or a stop from Claude) keep their kind word, such as "DUNGEON" or "ZONE". If some were not found, a line says "Dungeon not found for 2 bosses; build again to try again.": click **Build route** again to try them once more.

When the window is narrower than 1280 pixels, the character sheet, the route, the lists and the legend are shown one under the other.

## Import from a link to a BiS list

If the site with your BiS list gives no JSON, you can use a link to the page instead, as long as the page links its items to Wowhead (Wowhead's own BiS guides and mythicsim.com's BiS pages do).

1. Paste the link into the box "Or paste a link to a BiS list" under the JSON box, and click **Read link**. The page says "Reading the page..." meanwhile.
2. The app reads that one page and lists the Wowhead items it links to, each once, with "n of m ticked". The list has two parts:
   - **Best in slot** comes first: the page's best items, ticked, in page order, each with its slot or heading in small text (for example "Head").
   - **Alternatives** follows: every other item, unticked, under the page's own headings (for example "Best in Slot Head Armor ..." or "Neck"); items before the first heading are under "Top of the page".
3. The app finds the best items in one of three ways, tried in this order: the "Name" column of the page's first table that has one (Wowhead's Forever guides); the rows whose first cell starts with "Best" or "BiS" (Wowhead's Classic guides); or a "Best" label right after the item (mythicsim.com). Materials, enchants and the comments are never best. If the app can't tell, nothing is ticked, there is no Best in slot part, and the list says "Couldn't tell which items are best in slot. Tick the ones you want."
4. Some pages hold more than one best-in-slot list, for example mythicsim.com's "Tier 1 best in slot" and "Pre-raid best in slot". The app then asks "This page has more than one best-in-slot list. Which one do you want?", with one button per list showing how many best items it has, for example "Pre-raid best in slot (17 best)". Lists without best items, such as "Where to get it", are not offered. Pick one to see only that list's items. **Change list** asks again without reading the page again, and the ticks start afresh on each pick. Wowhead guides never ask which list.
5. Change the ticks as you like (**Untick all** and **Tick all** help), then click **Build route from these**. The ticked items are looked up and routed exactly like a pasted gear set.
6. At most 300 items are kept from one list, 50 lists and 2,000 items in all, best items first; a note says how many more there were.
7. The character sheet says "From a link". Each item moves to the place for its own slot once its lookup arrives, first come, first served: a second Head item, a third ring, anything that is not gear, and items Wowhead does not know stay in the area at the bottom.

If the link cannot be used, one line under the link box says why ("That is not a web address", "Couldn't reach that page", "That page is too big to read", "That isn't a web page", "No Wowhead item links found on that page", or that the app's local program isn't running) and nothing else changes. Pages that build their list with JavaScript in the browser give no item links and are not supported.

For your safety, the app reads only `http` and `https` addresses on the usual ports, refuses addresses on your own PC or home network (also after a redirect), reads one page of at most 3 MB within 10 seconds, sends no cookies, and passes only the item ids, names, group and list headings and best-in-slot marks to the page. Only one link is read at a time.

## Starting fresh: Clear and Forget saved lookups

**Clear** (under the link box) empties the page in one go: the JSON box, the link box, the item list, the character sheet, the route and the lines under them. Nothing is looked up or written, and your saved ticks and saved lookups are kept. Clear is off while a page is read, while lookups run, and while Claude is working; if the "Build with Claude" box is open, Clear closes it without sending anything.

**Forget saved lookups** deletes the Wowhead answers the app keeps in `data/saved-lookups.json`. It first says how many items are saved and asks; **Cancel** (or Escape) changes nothing. After **Forget**, the file is replaced by an empty one and the page says "Saved lookups forgotten." The next build looks every item up again, and if Wowhead can't be reached then, items show as not found instead of their saved answer. If nothing is saved, the page just says "Nothing is saved."; if the file is damaged, the app still offers to forget it. Your ticks are not touched.

## Ticking items you own

Tick an item's box in the route when you have it. The app works the route out again straight away, without looking anything up: the item is dimmed and marked "owned, skipped", and a stop whose items are all owned is marked "done", closed, and moved after the others. Untick it to put it back. Ticks are made in the route only; the character sheet shows them (dimmed, "owned", and "Owned n/total") but cannot be clicked. Tick boxes are off while a lookup runs, but stay on while the dungeons are found; a tick made then is kept.

Ticks are saved in `data/ticks.json`, beside the saved lookups, after every tick. They belong to the item, so they carry over after a restart and to a new gear set: when you build a route, saved ticks for items in the new gear set are kept (the app says how many), and ticks for items not in it are forgotten. If the ticks file is damaged, the app says so once and starts with none; your next tick replaces the file. If a save fails, your ticks are kept until you close the page and the next tick tries again. To clear all ticks, close the app and delete `data/ticks.json`.

If the app is open in two browser tabs, each tab saves all its ticks, so the last save wins.

## Build with Claude (optional)

If you have a Claude subscription, the app can ask Claude Code to order the route by travel. This is optional: without it the app works as before, and friends who do not have Claude Code simply see no **Build with Claude** button (the route panel says "Claude Code is not installed").

To turn it on:

1. Install the stand-alone Claude Code command with Anthropic's official Windows installer. In PowerShell run `irm https://claude.ai/install.ps1 | iex`. It is free with a Claude subscription and puts `claude.exe` in your user `.local\bin` folder. On macOS or Linux, use the official install command for your system from Anthropic's Claude Code documentation.
2. If the installer says `.local\bin` is not on your PATH, add that folder (`%USERPROFILE%\.local\bin`) to your user PATH (Windows: "Edit environment variables for your account", then **Path**, **New**), and restart the terminal (and VS Code, if you start the app from there).
3. Sign in once: run `claude` in a terminal and follow its sign-in steps, then close it. If you already use Claude Code in VS Code, it may already be signed in.
4. Start the app again (or just reload the page if it is running). The page asks the app whether `claude.exe` is on your PATH each time it opens.

To use it, build a route as usual, then click **Build with Claude**. A box shows exactly what will be sent: the app's fixed instruction and your route data. Nothing is sent until you click **Send to Claude**; **Cancel** or Escape sends nothing. The app waits up to 2 minutes, with a **Cancel** button. If Claude's route passes the app's checks, it replaces the plain route: zones and continents Claude gave are marked "(from Claude)", and **Back to plain route** returns to the plain one. Ticks work on Claude's route too, without re-ordering it. If anything goes wrong (not signed in, too slow, cancelled, or an answer that fails the checks), the plain route stays and the page says why.

What is sent to Claude: for each gear slot in the route, its position, item id, item name and slot; for each of those items, the places that drop or give it (place name, kind and lockout); and the plain route's stop names in order. What is not sent: your character's name, race, class or professions, your ticks, the items in the "Not in the route" lists, your files or anything else from your PC.

How Claude Code is run: once per request, as a single answer, with no tools (it cannot read files, run commands or browse), none of your Claude Code settings, hooks, plugins or tool servers, no saved session, and an empty temporary folder that is removed afterwards. Any `ANTHROPIC_API_KEY` or similar variables are removed first, so it always uses your subscription sign-in and never a paid API key.

## Saved lookups and "stale"

Each time you build a route the app looks every item up on Wowhead again. Good answers are saved in `data/saved-lookups.json` in the project folder (the folder is created on the first save). Saved results never expire.

If Wowhead cannot be reached for an item, the app uses its last saved result instead and marks it **stale** on the character sheet with its age, for example "stale (3 days)". A banner at the top says how old the oldest saved result is; **Retry** looks everything up again. If Wowhead does not know an item, it is shown as not found, never stale. If the saved file is damaged the app says so once and starts with no saved results; the next save replaces it. To clear the saved results, click **Forget saved lookups** (see "Starting fresh" above), or close the app and delete `data/saved-lookups.json`.

## Check that everything works

```
npm run check
```

This runs the type check, the tests, the formatter check and the linter. The tests use saved Wowhead answers and never call Wowhead, and they use small fake programs instead of Claude Code, so Claude Code is not needed to run them.

## Privacy

Wowhead is the only place item ids are sent automatically (one request per distinct item, or two when the feed cannot be used, plus one for its token set and one for each zone it names that is not yet known, from your PC). Your pasted gear set is not saved or sent anywhere else. When you click **Read link**, the app makes one plain request for that page (no cookies, no referrer, nothing about you or your gear); the page itself stays in the app. Only when you click **Send to Claude** is the route data listed under "Build with Claude" sent to Claude, through your own Claude Code sign-in.

## Where item sources come from

The app reads each item from Wowhead's WoW Forever item feed. It says where the item comes from: the monster that drops it (with its drop chance), a quest, a vendor, a crafting profession, a token set, or a world drop. It often names the zone too: then the app reads that zone once (at most 5 per item) and the stop is put there, for example "Stranglethorn Vale" for an item sold by Pix Xizzix. An item from a token set, such as a Soulforge piece, gets a stop named after the set. Crafted items go to "Crafted and Auction House", and world drops to "No usable source" with the reason "World drop".

If the feed cannot be used, the app reads Wowhead's short item tooltip instead, as earlier versions did. The tooltip only names the monster, so the app then finds its dungeon as described in "Use it". If Wowhead asks the app to slow down, it waits as told. A zone that cannot be read stays "Unknown" and is tried again on the next build.

Known limits: a quest or vendor for one faction only is still shown, because the gear set does not say your faction. An item dropped by many monsters, which Wowhead does not list one by one, shows as a world drop. A monster in the open world is shown as "(Dungeon)".

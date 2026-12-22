# Pre-BiS Route Planner

A small app for WoW Forever that runs on your own PC. Paste your gear set as JSON and the app looks each item up on Wowhead. It then shows a checklist route of where to get each piece, with ticks for the items you already own.

Optionally, it can ask **Claude Code** (with your own Claude subscription) to put the route in a better travel order.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer. Then, in the project folder:

```
npm install
npm start
```

Open http://localhost:8472/. Paste your gear set JSON, click **Build route**, and tick items as you get them. Ticks and lookups are saved in the `data/` folder.

No JSON? Paste a link to a BiS list (for example a Wowhead guide or a mythicsim.com BiS page) in the second box, click **Read link**, pick a list if the page has several, check the ticks (the **Best in slot** items start ticked, the **Alternatives** below them do not), and click **Build route from these**. **Clear** empties the page; **Forget saved lookups** deletes the saved Wowhead answers after asking.

Run `npm run check` to run the tests, formatter check and linter.

### Windows troubleshooting

- **`npm` is not recognized:** the terminal was opened before Node.js was installed. Close VS Code (or the terminal) completely and open it again.
- **"running scripts is disabled on this system":** PowerShell is blocking npm's launcher script. Either use `npm.cmd` in place of `npm` (for example `npm.cmd start`), or allow local scripts for your user account once:

  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  ```

  After that, plain `npm start` works in new terminals.

## Use your Claude Code subscription (optional)

Each person uses their own Claude subscription; nothing is shared and no API key is needed.

1. Install Claude Code. On Windows, in PowerShell: `irm https://claude.ai/install.ps1 | iex`. On macOS or Linux, see Anthropic's Claude Code docs.
2. If the installer says its folder (`%USERPROFILE%\.local\bin` on Windows) isn't on your PATH, add it to your user PATH and open a new terminal.
3. Run `claude` once and sign in with your Claude account, then close it.
4. Run `npm start` again, build a route, and click **Build with Claude**.

The app shows exactly what will be sent before anything goes to Claude, and **Cancel** sends nothing. Claude Code runs with no tools and none of your settings. If Claude's answer fails the app's checks, the plain route stays. Without Claude Code, the app works the same, but the button is hidden.

More detail is in [docs/how-to.md](docs/how-to.md).

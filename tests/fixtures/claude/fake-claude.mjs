// A fake Claude Code for the U7 runner tests, started with process.execPath. It never calls
// anything outside this PC. The first argument picks what it does; Claude Code's own arguments
// follow it.
//
//   good       prints a JSON result with a fixed answer text
//   echo       prints a JSON result whose text describes what it was given
//   is-error   prints a JSON result with is_error true
//   exit       writes an error line and ends with code 3
//   garbage    prints text that is not JSON
//   big        prints more than 256 KB, then waits
//   hang       starts a child that waits, writes both pids to the file named next, then waits

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const mode = process.argv[2];

function readInput() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function result(text, isError = false) {
  process.stdout.write(
    JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, result: text }),
  );
}

const wait = () => setInterval(() => undefined, 1000);

const input = await readInput();

if (mode === 'good') {
  result('{"stops":[]}');
} else if (mode === 'echo') {
  result(
    JSON.stringify({
      args: process.argv.slice(3),
      input,
      cwd: process.cwd(),
      env: Object.keys(process.env),
    }),
  );
} else if (mode === 'is-error') {
  result('Not logged in. Please run /login\nsecond line', true);
} else if (mode === 'exit') {
  process.stderr.write('Something broke in the fake\nsecond line\n');
  process.exitCode = 3;
} else if (mode === 'garbage') {
  process.stdout.write('this is not json');
} else if (mode === 'big') {
  process.stdout.write('x'.repeat(300 * 1024));
  wait();
} else if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], {
    stdio: 'inherit',
  });
  writeFileSync(process.argv[3], JSON.stringify({ parent: process.pid, child: child.pid }));
  wait();
} else {
  process.stderr.write(`unknown mode ${mode}\n`);
  process.exitCode = 2;
}

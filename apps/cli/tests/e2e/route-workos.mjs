/** Loaded into the CLI under test: sends WorkOS calls to the fake server. */
const real = globalThis.fetch;
globalThis.fetch = (input, init) =>
  real(
    String(input).replace(
      "https://api.workos.com",
      process.env.NEXT_PUBLIC_CONVEX_URL
    ),
    init
  );

if (process.env.FAKE_TERMINAL) {
  process.stdin.isTTY = true;
  process.stdout.isTTY = true;
}

if (process.env.FAKE_WIDTH) {
  const noop = () => true;
  Object.assign(process.stderr, {
    isTTY: true,
    columns: Number(process.env.FAKE_WIDTH),
    cursorTo: noop,
    clearLine: noop,
    moveCursor: noop,
  });
}

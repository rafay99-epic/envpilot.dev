let enabled = false;

/** With `--json`, stdout carries one JSON value and everything else is stderr. */
export function enableJsonOutput(): void {
  enabled = true;
}

export function isJsonOutput(): boolean {
  return enabled;
}

export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

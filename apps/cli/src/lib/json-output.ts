let enabled = false;

export function enableJsonOutput(): void {
  enabled = true;
}

export function isJsonOutput(): boolean {
  return enabled;
}

export function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  materialiseSecretFiles,
  modeMatches,
  selectSecretFiles,
  type WrittenSecretFile,
} from "./secretFiles";
import type { ApiService, SecretFileRow } from "./api";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "envpilot-ext-files-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function digestOf(contents: Buffer, salt: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256")
    .update(Buffer.concat([Buffer.from(salt, "base64"), contents]))
    .digest("base64");
}

function row(over: Partial<SecretFileRow> = {}): SecretFileRow {
  return {
    _id: "f1",
    name: "Keystore",
    path: "android/app/upload.jks",
    mode: "0400",
    size: 8,
    sha256: "",
    digestSalt: Buffer.from("0123456789abcdef").toString("base64"),
    environments: ["development"],
    projectId: "p1",
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    access: "read",
    ...over,
  } as SecretFileRow;
}

function fakeApi(files: SecretFileRow[], content: string): ApiService {
  return {
    listSecretFiles: async () => files,
    getSecretFileContent: async () => ({
      name: files[0].name,
      path: files[0].path,
      mode: files[0].mode,
      size: content.length,
      sha256: files[0].sha256,
      content: Buffer.from(content).toString("base64"),
    }),
  } as unknown as ApiService;
}

const materialise = async (
  api: ApiService,
  options: Parameters<typeof materialiseSecretFiles>[4] = {}
) =>
  materialiseSecretFiles(
    api,
    await api.listSecretFiles("p1"),
    ["development"],
    root,
    options
  );

describe("read-only files on Windows", () => {
  const platform = process.platform;
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    chmodSync(root, 0o700);
  });

  it("stays read-only when the replacement fails", async () => {
    const file = row({ path: "upload.jks" });
    const existing = join(root, "upload.jks");
    writeFileSync(existing, "old", { mode: 0o400 });
    writeFileSync(join(root, ".gitignore"), "upload.jks\n");
    chmodSync(root, 0o500);
    const result = await materialise(fakeApi([file], "keystore"), {
      force: true,
    });
    expect(result.failed).toHaveLength(1);
    expect(readFileSync(existing, "utf-8")).toBe("old");
    expect(statSync(existing).mode & 0o777).toBe(0o400);
  });
});

describe("guard registration", () => {
  it("registers a file it just wrote", async () => {
    const file = row();
    const registered: WrittenSecretFile[] = [];

    const result = await materialise(fakeApi([file], "keystore"), {
      onWritten: async (f) => void registered.push(f),
    });

    expect(result.written).toEqual(["android/app/upload.jks"]);
    expect(registered.map((r) => r.path)).toEqual(["android/app/upload.jks"]);
    expect(registered[0].numericMode).toBe(0o400);
  });

  it("registers a file that is ALREADY in sync", async () => {
    const contents = Buffer.from("keystore");
    const salt = Buffer.from("0123456789abcdef").toString("base64");
    const file = row({ sha256: await digestOf(contents, salt) });
    const api = fakeApi([file], "keystore");

    await materialise(api, {});

    const registered: WrittenSecretFile[] = [];
    const second = await materialise(api, {
      onWritten: async (f) => void registered.push(f),
    });

    expect(second.written, "nothing re-downloaded").toEqual([]);
    expect(second.unchanged).toEqual(["android/app/upload.jks"]);
    expect(
      registered.map((r) => r.path),
      "an in-sync file must still be guarded"
    ).toEqual(["android/app/upload.jks"]);
  });

  it("never registers a file it refused to overwrite", async () => {
    writeFileSync(join(root, "local.key"), "tampered");
    const modified = row({ path: "local.key", sha256: "does-not-match" });

    const registered: WrittenSecretFile[] = [];
    const result = await materialise(fakeApi([modified], "server"), {
      onWritten: async (f) => void registered.push(f),
    });

    expect(result.conflicts).toEqual(["local.key"]);
    expect(registered).toEqual([]);
  });

  it("passes the file's own permission bits, never 0444", async () => {
    const registered: WrittenSecretFile[] = [];
    await materialise(fakeApi([row({ mode: "0400" })], "k"), {
      onWritten: async (f) => void registered.push(f),
    });
    expect(registered[0].numericMode).toBe(0o400);
    expect(registered[0].numericMode).not.toBe(0o444);
  });

  it("brackets its writes with setSyncing so the watcher does not self-trip", async () => {
    const calls: boolean[] = [];
    await materialise(fakeApi([row()], "keystore"), {
      setSyncing: (v) => calls.push(v),
    });
    expect(calls).toEqual([true, false]);
  });

  it("repairs loosened permissions on an in-sync file", async () => {
    const contents = Buffer.from("keystore");
    const salt = Buffer.from("0123456789abcdef").toString("base64");
    const file = row({ sha256: await digestOf(contents, salt) });
    const api = fakeApi([file], "keystore");

    await materialise(api, {});
    const target = join(root, "android/app/upload.jks");
    chmodSync(target, 0o644);
    expect(modeMatches(root, "android/app/upload.jks", "0400")).toBe(false);

    await materialise(api, {});

    expect(statSync(target).mode & 0o777).toBe(0o400);
    expect(readFileSync(target).toString()).toBe("keystore");
  });
});

describe("server changes", () => {
  it("replaces an untouched copy but not a file the user changed", async () => {
    writeFileSync(join(root, "a.key"), "v1");
    const api = fakeApi([row({ path: "a.key", sha256: "v2-digest" })], "v2");

    const edited = await materialise(api, {
      isUntouchedCopy: async () => false,
    });
    expect(edited.conflicts).toEqual(["a.key"]);

    const untouched = await materialise(api, {
      isUntouchedCopy: async () => true,
    });
    expect(untouched.written).toEqual(["a.key"]);
    expect(readFileSync(join(root, "a.key"), "utf-8")).toBe("v2");
  });

  it("takes files of every environment, the first one winning a shared path", () => {
    const files = [
      row({ _id: "s", path: "x.pem", environments: ["staging"] }),
      row({ _id: "d", path: "x.pem", environments: ["development"] }),
      row({ _id: "y", path: "y.pem", environments: ["staging"] }),
      row({ _id: "z", path: "z.pem", environments: ["production"] }),
    ];
    expect(
      selectSecretFiles(files, ["development", "staging"]).map((f) => f._id)
    ).toEqual(["d", "y"]);
  });
});

describe("path denylist", () => {
  it("refuses stored paths inside git and editor directories", async () => {
    const files = [
      row({ path: ".husky/pre-commit" }),
      row({ path: "x/.git/hooks/post-checkout" }),
    ];
    const result = await materialise(fakeApi(files, "#!/bin/sh\n"));
    expect(result.failed.map((f) => f.path)).toEqual([
      ".husky/pre-commit",
      "x/.git/hooks/post-checkout",
    ]);
    expect(() => statSync(join(root, ".husky"))).toThrow();
  });
});

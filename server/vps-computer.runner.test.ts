import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock, stopMock } = vi.hoisted(() => ({ spawnMock: vi.fn(), stopMock: vi.fn() }));

vi.mock("node:child_process", async () => ({
  ...(await vi.importActual<typeof import("node:child_process")>("node:child_process")),
  spawn: spawnMock,
}));
vi.mock("./procs.ts", async () => ({
  ...(await vi.importActual<typeof import("./procs.ts")>("./procs.ts")),
  killCliTree: stopMock,
}));

import { defaultRunner } from "./vps-computer.ts";
import { resolveCliSpawn } from "./env-path.ts";

type FakeChild = EventEmitter & {
  stdin: Writable;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdin = new Writable({ write: (_chunk, _encoding, callback) => callback() });
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => true);
  spawnMock.mockReturnValue(child);
  return child;
}

const spawned = () => vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());

describe("default VPS command runner", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    stopMock.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("collects output and resolves after the child closes", async () => {
    const child = fakeChild();
    const result = defaultRunner(["info"], { input: "request" });
    await spawned();

    child.stdout.write("out");
    child.stderr.write("err");
    child.emit("close", 0, null);

    await expect(result).resolves.toEqual({ stdout: "out", stderr: "err" });
    const resolved = resolveCliSpawn("docker", ["info"]);
    expect(spawnMock).toHaveBeenCalledWith(resolved.command, resolved.args, {
      shell: false,
      env: expect.objectContaining({ PATH: expect.any(String) }),
      stdio: ["pipe", "pipe", "pipe"],
      ...(process.platform === "win32" ? { windowsHide: true } : { detached: true }),
    });
  });

  it("turns stdin EPIPE into a rejected command instead of an unhandled error", async () => {
    const child = fakeChild();
    const result = defaultRunner(["build", "-"], { input: "Dockerfile" });
    await spawned();

    child.stdin.emit("error", new Error("write EPIPE"));

    await expect(result).rejects.toThrow("Docker-over-SSH stdin failed: write EPIPE");
    expect(stopMock).toHaveBeenCalledWith(child, 5_000);
    expect(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed).toBe(true);
    child.emit("close", 1, null);
  });

  it("waits for owned-tree cleanup after timeout even when Docker closes first", async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    let finishCleanup!: () => void;
    stopMock.mockReturnValue(new Promise<void>((resolve) => { finishCleanup = resolve; }));
    let settled = false;
    const result = defaultRunner(["info"], { timeoutMs: 100 });
    void result.then(() => { settled = true; }, () => { settled = true; });
    const rejection = expect(result).rejects.toThrow("Docker-over-SSH command timed out");

    await vi.advanceTimersByTimeAsync(100);
    expect(stopMock).toHaveBeenCalledWith(child, 5_000);
    child.emit("close", null, "SIGTERM");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);
    finishCleanup();
    await rejection;
    expect(child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  });

  it("refuses an already cancelled command without spawning Docker", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(defaultRunner(["exec", "fixture"], { signal: abort.signal })).rejects.toMatchObject({ name: "AbortError", status: 499 });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("waits for owned-tree cleanup after cancellation even if Docker reports success meanwhile", async () => {
    const child = fakeChild();
    const abort = new AbortController();
    let finishCleanup!: () => void;
    stopMock.mockReturnValue(new Promise<void>(resolve => { finishCleanup = resolve; }));
    let settled = false;
    const result = defaultRunner(["exec", "fixture"], { signal: abort.signal });
    void result.then(() => { settled = true; }, () => { settled = true; });
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError", status: 499 });
    abort.abort();
    child.emit("close", 0, null);
    await Promise.resolve();
    expect(stopMock).toHaveBeenCalledWith(child, 5_000);
    expect(settled).toBe(false);
    finishCleanup();
    await rejected;
    expect(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed).toBe(true);
  });

  it.skipIf(process.platform === "win32").each(["timeout", "stdin", "abort"])("reaps real SSH-like grandchildren after %s without stopping an unrelated master", async (failure) => {
    const { spawn: realSpawn } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const { killCliTree: realStop } = await vi.importActual<typeof import("./procs.ts")>("./procs.ts");
    stopMock.mockImplementation(realStop);
    const idle = "setInterval(() => {}, 1000)";
    const helperCode = `process.on('SIGTERM', () => {}); console.log(process.pid); ${idle}`;
    const dockerCode = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helperCode)}], { stdio: ['ignore', 'inherit', 'inherit'] }); ${idle}`;
    let docker!: ChildProcess;
    let helperPid!: Promise<string>;
    spawnMock.mockImplementation((_command, _args, options) => {
      docker = realSpawn(process.execPath, ["-e", dockerCode], options);
      helperPid = new Promise((resolve) => docker.stdout!.once("data", (chunk) => resolve(String(chunk).trim())));
      return docker;
    });
    const master = realSpawn(process.execPath, ["-e", idle], { detached: true, stdio: "ignore" });
    const masterClosed = new Promise<void>((resolve) => master.once("close", () => resolve()));
    let helper = 0;
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const abort = new AbortController();
    const result = defaultRunner(["info"], { timeoutMs: failure === "timeout" ? 1_000 : 20_000, signal: abort.signal });
    const rejected = expect(result).rejects.toThrow(failure === "timeout" ? "command timed out" : failure === "abort" ? "command cancelled" : "stdin failed");
    try {
      await spawned();
      helper = Number(await helperPid);
      expect(alive(helper)).toBe(true);
      if (failure === "stdin") docker.stdin!.emit("error", new Error("write EPIPE"));
      if (failure === "abort") abort.abort();
      await rejected;
      expect(alive(helper)).toBe(false);
      expect(docker.exitCode !== null || docker.signalCode !== null).toBe(true);
      expect(docker.stdin!.destroyed && docker.stdout!.destroyed && docker.stderr!.destroyed).toBe(true);
      expect(alive(master.pid!)).toBe(true);
      spawnMock.mockImplementation((_command, _args, options) => realSpawn(process.execPath, ["-e", "console.log('recovered')"], options));
      await expect(defaultRunner(["info"], { timeoutMs: 2_000 })).resolves.toMatchObject({ stdout: "recovered\n" });
    } finally {
      await realStop(docker, 0);
      if (helper && alive(helper)) process.kill(helper, "SIGKILL");
      if (master.pid && alive(master.pid)) master.kill("SIGKILL");
      await masterClosed;
    }
  }, 15_000);
});

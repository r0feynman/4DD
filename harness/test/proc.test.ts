// 하네스가 띄운 프로세스의 뒷정리 (2026-12-05): replay가 띄운 서버가 끝난 뒤에도 남지 않게, 표식이 붙은 프로세스를 끈다
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { killMarked, markedPids, markerEnv } from "../src/proc.ts";
import { spawnRunner } from "../src/replay.ts";
import { mkdirSync, writeFileSync } from "node:fs";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("표식이 붙은 프로세스 끄기", () => {
  it.runIf(process.platform === "linux")("실행이 끝난 뒤 남은 손주 프로세스(서버)를 찾아 끄고, 표식이 다른 프로세스는 건드리지 않는다", () => {
    const dir = mkdtempSync(join(tmpdir(), "4dd-proc-"));
    const start = (id: string, file: string) => {
      // 실행(sh)은 곧 끝나고, 그 손주(sleep)는 남는다: replay의 후보 서버와 같은 꼴
      spawnSync("sh", ["-c", `sleep 300 >/dev/null 2>&1 & echo $! > ${file}`], { env: { ...process.env, ...markerEnv(id) } });
      return Number(readFileSync(file, "utf8").trim());
    };
    const mine = start("test-mine", join(dir, "a"));
    const other = start("test-other", join(dir, "b"));
    try {
      expect(alive(mine)).toBe(true);
      expect(markedPids("test-mine")).toEqual([mine]);
      expect(killMarked("test-mine")).toBe(1);
      expect(alive(mine)).toBe(false);
      expect(alive(other)).toBe(true);
      expect(killMarked("test-mine")).toBe(0);
    } finally {
      killMarked("test-other");
    }
    expect(alive(other)).toBe(false);
  });

  it.runIf(process.platform === "linux")("replay의 실행(spawnRunner)이 끝나면, 그 실행이 따로 띄워 둔 서버(새 프로세스 그룹)도 끈다", () => {
    const dir = mkdtempSync(join(tmpdir(), "4dd-proc-run-"));
    mkdirSync(join(dir, "src"), { recursive: true });
    const pidFile = join(dir, "server.pid");
    // 가짜 4dd run: 서버를 떼어 띄우고(detached) 곧 끝남
    writeFileSync(join(dir, "src", "cli.ts"), `import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nconst c = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });\nc.unref();\nwriteFileSync(${JSON.stringify(pidFile)}, String(c.pid));\n`);
    const r = spawnRunner({ version: { dir } as never, root: dir, agent: undefined, timeoutMs: 30_000 } as never);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(r.output).toMatch(/이 실행이 띄우고 남긴 프로세스 1개를 껐습니다/);
    expect(alive(pid)).toBe(false);
  });
});


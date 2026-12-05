// 가린 비교의 오너 답을 원장에 (조각 6, 2026-12-05)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
describe("가린 비교의 오너 답을 원장에 (조각 6, 2026-12-05)", () => {
  it("풀어 낸 결과(새 하네스 쪽 수, 전체 평가)와 오너의 말을 원장에 남기고 커밋한다. 같은 댓글은 두 번 옮기지 않는다", async () => {
    const { initProject, fixtureDir } = await import("../src/init.ts");
    const { recordBlind } = await import("../src/po.ts");
    const { readEvents } = await import("../src/ledger.ts");
    const { git } = await import("../src/git.ts");
    const root = join(mkdtempSync(join(tmpdir(), "4dd-blind-rec-")), "proj");
    initProject(root, { from: fixtureDir("login-app"), install: false });
    const key = { id: "CMP9", created: "2026-12-05", old: { root: "/o", feature: "f", harness: "0.15.0" }, new: { root: "/n", feature: "f", harness: "0.31.0" }, pairs: [{ n: 1, title: "로그인", a: "old" as const, old: "S1", new: "S1" }, { n: 2, title: "환영", a: "new" as const, old: "S2", new: "S2" }] };
    const msg = recordBlind(root, key as never, "비교 CMP9 · 1B 2A · 전체: 완성 선언해도 됨", { by: "po", channel: "page", who: "the user", comment: "c-1" }, {});
    expect(msg).toMatch(/새 하네스\(0\.31\.0\) 쪽 2\/2 · 전체 완성 선언해도 됨/);
    const ev = readEvents(root).events.filter((e) => e.type === "human" && e.kind === "blind").at(-1);
    expect(ev && ev.type === "human" ? ev.blind : null).toEqual({ id: "CMP9", new: 2, picked: 2, of: 2, overall: "ready", old_harness: "0.15.0", new_harness: "0.31.0" });
    expect(git(root, ["status", "--porcelain", "--", ".4dd/human"]).trim()).toBe("");
    expect(() => recordBlind(root, key as never, "비교 CMP9 · 1A 2A · 전체: 아직", { by: "po", channel: "page", who: "the user", comment: "c-1" }, {})).toThrow(/이미 옮긴 댓글/);
  });
});

// 오너 선택에서 배우기 (조각 6 10단계, 각본): N04에서 디자인을 「아직」으로 되돌린 말은 그 디자인 노드의 학습 후보가 되고,
// 회고 패킷의 「스펙과 화면 품질」에 시안 고르기(리뷰 추천과 PO의 고름)와 다시 요청한 횟수가 보인다.
import { describe, expect, it } from "vitest";
import { loadNodes } from "../src/nodes.ts";
import { draftChoiceLines } from "../src/retro.ts";

const nodes = loadNodes();
const C = { schema_version: 1, harness: "0.38.0" } as const;

describe("회고 패킷의 시안 고르기", () => {
  it("지난 회고 뒤로 이번 스프린트까지 PO의 고름과 리뷰의 추천, 다시 요청한 횟수를 적는다", () => {
    const events = [
      { type: "human", ts: "2026-12-04T09:00:00.000Z", ...C, id: "HU2", node: "N00", task: null, kind: "drafts", review: "RV1", by: "po", channel: "page", text_hash: "a" },
      { type: "human", ts: "2026-12-04T10:00:00.000Z", ...C, id: "HU5", node: "N00", task: null, kind: "drafts", review: "RV2", by: "po", channel: "chat", text_hash: "b" },
      { type: "human", ts: "2026-12-05T00:35:00.000Z", ...C, id: "HU9", node: "N00", task: null, kind: "approve", review: "RV6", by: "po", channel: "page", text_hash: "c", draft: "r5/A", draft_pick: "r5/C" },
      { type: "sprint", ts: "2026-12-05T02:00:00.000Z", ...C, id: "SP1", action: "start", features: ["login-screen"] },
      { type: "node_start", ts: "2026-12-05T02:01:00.000Z", ...C, id: "NR50", node: "N21", task: null, sprint: "SP1", session: null },
    ];
    expect(draftChoiceLines(events as never, nodes, "SP1", null)).toEqual(["- 시안 고르기: 리뷰 추천 r5/C → PO가 r5/A (리뷰의 추천과 다름) (RV6, HU9)", "- 시안을 다시 요청: 2번 (HU2, HU5)"]);
    // 시안을 고르지 않은 스프린트는 줄을 더하지 않는다
    expect(draftChoiceLines(events.slice(3) as never, nodes, "SP1", null)).toEqual([]);
  });
});

describe("N04에서 디자인을 「아직」으로 되돌린 말", () => {
  it("디자인 노드로 되돌리거나 디자인 원인이면 그 디자인 노드의 학습 후보로 보낸다 (스펙 원인은 그대로 N04)", async () => {
    const { designRejectNode } = await import("../src/po.ts");
    expect(designRejectNode(nodes, "N00F", "design_wrong")).toBe("N00F");
    expect(designRejectNode(nodes, "N03W", undefined)).toBe("N03W");
    expect(designRejectNode(nodes, undefined, "design_missing_state")).toBe("N03F");
    expect(designRejectNode(nodes, undefined, "design_wrong")).toBe("N03F");
    expect(designRejectNode(nodes, "N02", "spec_ambiguous")).toBeNull();
    expect(designRejectNode(nodes, undefined, "spec_ambiguous")).toBeNull();
  });
});

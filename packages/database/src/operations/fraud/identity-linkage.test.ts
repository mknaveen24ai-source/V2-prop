import { describe, expect, it } from "vitest";
import {
  IDENTITY_SIGNAL_TYPES,
  IDENTITY_SIGNAL_WEIGHTS,
  IDENTITY_STRONG_EDGE_SCORE,
} from "./constants.js";
import { clusterUsers, isStrongLink, scoreLinkEdge, type LinkEdge } from "./identity-linkage.js";

function edge(a: string, b: string, score = 100): LinkEdge {
  return { userA: a, userB: b, score, signalTypes: ["KYC_IDENTITY"], sharedSignals: [] };
}

describe("F-01 edge scoring (D-37, D-38)", () => {
  it("scores distinct shared types once and caps at 100", () => {
    expect(scoreLinkEdge(["IP"])).toBe(20);
    expect(scoreLinkEdge(["DEVICE", "DEVICE", "DEVICE"])).toBe(40);
    expect(scoreLinkEdge(["DEVICE", "IP"])).toBe(60);
    expect(scoreLinkEdge(["KYC_IDENTITY", "PAYOUT_WALLET", "EMAIL"])).toBe(100);
    expect(scoreLinkEdge([])).toBe(0);
  });

  it("treats DEVICE + IP as a link but never a single weak signal", () => {
    expect(IDENTITY_STRONG_EDGE_SCORE).toBe(60);
    expect(isStrongLink(scoreLinkEdge(["DEVICE", "IP"]))).toBe(true);
    expect(isStrongLink(scoreLinkEdge(["IP"]))).toBe(false);
    expect(isStrongLink(scoreLinkEdge(["DEVICE"]))).toBe(false);
    for (const type of IDENTITY_SIGNAL_TYPES) {
      const alone = isStrongLink(scoreLinkEdge([type]));
      expect(alone).toBe(IDENTITY_SIGNAL_WEIGHTS[type] >= 60);
    }
    expect(isStrongLink(scoreLinkEdge(["EMAIL"]))).toBe(true);
  });
});

describe("F-01 clustering", () => {
  it("joins users transitively over strong edges and keeps unlinked users alone", () => {
    const clusters = clusterUsers(
      ["a", "b", "c", "d", "e", "z"],
      [edge("a", "b"), edge("b", "c"), edge("d", "e")],
    );
    expect(clusters.map((cluster) => cluster.members)).toEqual([
      ["a", "b", "c"],
      ["d", "e"],
      ["z"],
    ]);
    expect(clusters[0]!.edges).toHaveLength(2);
    expect(clusters[2]!.edges).toHaveLength(0);
  });

  it("includes users that appear only in edges", () => {
    expect(clusterUsers([], [edge("x", "y")])[0]!.members).toEqual(["x", "y"]);
  });
});

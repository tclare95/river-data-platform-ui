import { describe, expect, it } from "vitest";
import { narrows, nationalQuery, searchRank, searchText, searchWords } from "@/lib/station-search";

describe("station search text", () => {
  it.each([
    ["King’s Mill", "kings mill"],
    ["Betws-y-Coed", "betws y coed"],
    ["Dŵr Tŷ", "dwr ty"],
    ["St. Neots (u/s)", "st neots u s"],
  ])("compares %s without case, accents or punctuation", (text, expected) =>
    expect(searchText(text)).toBe(expected),
  );

  it("sends one canonical query, and none that RDP would refuse", () => {
    expect(nationalQuery("  River AVON at Evesham ")).toBe("avon evesham");
    expect(nationalQuery("Avon near Bath")).toBe("avon bath");
    expect(nationalQuery("river")).toBe("river");
    for (const text of ["", "wy", "a-b", "a b c d e f g h i", "x".repeat(101)])
      expect(nationalQuery(text)).toBeUndefined();
    const canonical = nationalQuery("The River Dee and Afon")!;
    expect(nationalQuery(canonical)).toBe(canonical);
  });

  it("reuses an answer only when the new words extend it", () => {
    expect(narrows("dartford", "dart")).toBe(true);
    expect(narrows("dart holne", "dar")).toBe(true);
    expect(narrows("dar", "dart")).toBe(false);
    // "oxbridge" can match "Ox Bridge", which an answer for "bridge" or "xbr" need not hold.
    expect(narrows("oxbridge", "xbr")).toBe(false);
    expect(narrows("trent", "river")).toBe(false);
  });

  it("ranks exact, then prefix, then words, then parts of words", () => {
    const rank = (query: string, ...fields: string[]) => searchRank(searchWords(query), fields);
    expect(rank("river trent", "Colwick", "River Trent")).toBe(0);
    expect(rank("e2900", "Weir", "E2900")).toBe(0);
    expect(rank("col", "Colwick", "River Trent")).toBe(1);
    expect(rank("trent col", "Colwick", "River Trent")).toBe(2);
    expect(rank("wick", "Colwick", "River Trent")).toBe(3);
    expect(rank("dart", "Colwick", "River Trent")).toBeUndefined();
    expect(rank("kingsmill", "King's Mill", "River Cherwell")).toBe(2);
    expect(rank("ingsmill", "King's Mill", "River Cherwell")).toBeUndefined();
    expect(rank("millriver", "King's Mill", "River Cherwell")).toBeUndefined();
  });
});

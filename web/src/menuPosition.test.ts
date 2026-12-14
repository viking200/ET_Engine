/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { MENU_GUTTER, menuLeft } from "./menuPosition";
import mainSource from "./main.ts?raw";

const VIEW = 375;
const inside = (left: number, width: number, view = VIEW) => left >= MENU_GUTTER && left + width <= view - MENU_GUTTER;

describe("profile menu placement at 375px", () => {
  it("does not clip off the left edge when the trigger wrapped to the left side of the header", () => {
    const left = menuLeft(170, 260, VIEW); // right-aligned would start at -90
    expect(left).toBe(MENU_GUTTER);
    expect(inside(left, 260)).toBe(true);
  });

  it("stays right-aligned with the trigger when there is room", () => {
    expect(menuLeft(359, 220, VIEW)).toBe(139);
    expect(menuLeft(1260, 220, 1280)).toBe(1040);
  });

  it("never runs past the right edge, and the widest capped menu fits exactly", () => {
    expect(inside(menuLeft(375, 220, VIEW), 220)).toBe(true);
    const widest = VIEW - 2 * MENU_GUTTER;
    for (const right of [60, 200, 375]) expect(inside(menuLeft(right, widest, VIEW), widest)).toBe(true);
  });

  it("is what the profile menu uses", () => {
    expect(mainSource).toContain("menuLeft(trigger.getBoundingClientRect().right, list.offsetWidth");
  });
});

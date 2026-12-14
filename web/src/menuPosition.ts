// Horizontal placement of a dropdown menu. Pure so it is unit-tested.

export const MENU_GUTTER = 8;

/** Viewport x of the menu's left edge: right-aligned with its trigger, then clamped so that the whole menu stays
 *  `gutter` px inside the viewport. A menu wider than that space starts at the gutter (CSS caps its width). */
export function menuLeft(triggerRight: number, menuWidth: number, viewportWidth: number, gutter = MENU_GUTTER): number {
  return Math.max(gutter, Math.min(triggerRight - menuWidth, viewportWidth - gutter - menuWidth));
}

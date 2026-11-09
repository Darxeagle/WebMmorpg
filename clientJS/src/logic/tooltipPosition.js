// Shared cursor-anchored tooltip placement for every popup tooltip: flips to whichever side of the cursor actually fits,
// then clamps to the viewport, so a tooltip near a screen edge is never clipped off-screen. Pure math, no DOM (the old
// client's tooltipPosition.js; Godot has no twin, the engine places its tooltips).
export const OFFSET = 16;
export const MARGIN = 8;

/**
 * Given the cursor point, the tooltip's own size and the viewport size, returns the clamped `{ x, y }` top-left so the
 * tooltip stays fully on-screen: first flips to the opposite side of the cursor on whichever axis the default offset
 * would overflow, then clamps in case the tooltip is wider / taller than the viewport itself.
 */
export function computeTooltipPosition(cursorX, cursorY, tooltipWidth, tooltipHeight, viewportWidth, viewportHeight) {
    let x = cursorX + OFFSET;
    if (x + tooltipWidth + MARGIN > viewportWidth) x = cursorX - tooltipWidth - OFFSET;
    x = Math.max(MARGIN, Math.min(x, viewportWidth - tooltipWidth - MARGIN));

    let y = cursorY + OFFSET;
    if (y + tooltipHeight + MARGIN > viewportHeight) y = cursorY - tooltipHeight - OFFSET;
    y = Math.max(MARGIN, Math.min(y, viewportHeight - tooltipHeight - MARGIN));

    return { x, y };
}

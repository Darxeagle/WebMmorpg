// Puts Pixi's render groups back in a state where the next render() works after a render() threw half way.
//
// Pixi 8 (RenderGroupSystem._updateRenderGroups) clears a group's `childrenRenderablesToUpdate.list` but resets its `.index` only after the group was
// built. When something throws in between (a sprite whose texture was destroyed, say), the list is null while the index is still > 0, and every
// later render() dies in validateRenderables ("Cannot read properties of null (reading 'renderPipeId')"): the canvas stays frozen for good.
// Zeroing the index and asking for a full rebuild (`structureDidChange`) is exactly what a fresh group would do.

/** Repairs `root` (a Container that is a render group, e.g. the stage) and every render group below it. Returns how many groups it touched. */
export function repairRenderGroups(root) {
    const first = root && root.renderGroup;
    if (!first) return 0;
    let n = 0;
    const stack = [first];
    while (stack.length) {
        const g = stack.pop();
        if (!g) continue;
        const pending = g.childrenRenderablesToUpdate;
        if (pending) {
            if (pending.list) pending.list.fill(null);
            pending.index = 0;
        }
        g.structureDidChange = true;
        n++;
        const kids = g.renderGroupChildren;
        if (kids) for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
    }
    return n;
}

import { labelForShape } from './shapeLabel.js';

// Shared "draggable, selectable MapModel-shape row" builder for the tree adapters — originally factored
// out because both the Gameplay and Visual tabs needed the identical generic row shape (select via
// tools.selectShape, reorder-within-dragGroup via map.moveToIndex); Visual was later folded into
// GameplayTreeAdapter (the tabs merged into one "Location" view), leaving this as GameplayTreeAdapter's
// sole caller today, but the shape stays generic (dragGroup/realIndex computed by the caller) rather than
// being pulled back inline, since it's the same "generator over ordinary primitives" boundary worth
// keeping for whatever the next tree-listed shape kind turns out to be.
export function shapeTreeRow(map, tools, shape, dragGroup, realIndex) {
  return {
    id: shape.id,
    label: labelForShape(shape, map.kindOf(shape.id)),
    selected: shape.id === tools.selectedId,
    draggable: true,
    dragGroup,
    onDrop: (draggedId) => map.moveToIndex(draggedId, realIndex),
    onClick: () => tools.selectShape(shape.id),
  };
}

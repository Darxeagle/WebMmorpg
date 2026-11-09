import { KIND_TO_ARRAY } from './MapModel.js';

// Shared by ToolController.deleteGroup and LocationsController.regenerateCity's undo — both need the
// identical "snapshot a group's members for later restore" operation (deep-clone every current member
// shape along with its home array + index, so it can be spliced back exactly where it was regardless of
// what happens to the array in between — an ordinary delete, or cityGenerator's own delete-then-rebuild).
export function snapshotGroupMembers(map, group) {
  const deletions = [];
  for (const id of group.memberIds) {
    const kind = map.kindOf(id);
    const arrayName = KIND_TO_ARRAY[kind];
    if (!arrayName) continue;
    const array = map[arrayName];
    const index = array.findIndex((s) => s.id === id);
    if (index < 0) continue;
    deletions.push({ arrayName, index, shape: JSON.parse(JSON.stringify(array[index])) });
  }
  return { groupSnapshot: { ...group }, deletions };
}

// The inverse of snapshotGroupMembers: splices every deleted member back into its own original
// array/index (sorted ascending by index so re-inserting several members back into the SAME array
// doesn't shift the target index of a later insertion — splicing into a DIFFERENT array never interacts,
// so a single combined sort across all of them is enough), then re-adds the group itself with its
// restored member ids. Returns the restored memberIds so a caller can e.g. re-select one of them.
export function restoreGroupSnapshot(map, { groupSnapshot, deletions }) {
  const sorted = [...deletions].sort((a, b) => a.index - b.index);
  for (const d of sorted) map[d.arrayName].splice(d.index, 0, d.shape);
  const memberIds = deletions.map((d) => d.shape.id);
  map.groups.push({ ...groupSnapshot, memberIds });
  return memberIds;
}

// Shared by cityGenerator.generateCity and zoneListGenerator.generateZoneList (glade/farmland/pasture/
// plain) — both anchor their generated content to one cell via a group carrying an inert "which cell
// owns me" field (`cityCellIndex`/`gladeCellIndex`/`farmlandCellIndex`/`pastureCellIndex`/
// `plainCellIndex`), and both need the identical "find that cell's existing group and clear its old
// generated members first, or start a fresh empty group" reset before re-stamping fresh shapes. Returns
// the group (existing or newly created) with `memberIds` already emptied — the caller fills it back in
// and calls `map.setGroupMembers` itself once its own generation is done.
export function resetGeneratorGroup(map, cellField, cellIndex, defaultName) {
  let group = map.groups.find((g) => g[cellField] === cellIndex);
  if (group) {
    for (const id of [...group.memberIds]) map.removeById(id);
  } else {
    group = map.addGroup(defaultName, []);
    group[cellField] = cellIndex;
  }
  return group;
}

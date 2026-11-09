// @vitest-environment happy-dom
//
// TreeView is the ONE thing every tab's tree (Gameplay/Locations) renders through — see its own
// header comment for the full TreeNode contract. This file tests that generic contract only: plain node
// objects in, DOM/interaction behavior out. It deliberately never constructs a "real" domain node (a
// shape, a cell, a location) — that's each adapter's own test file's job (see
// GameplayTreeAdapter.test.js) — this file's whole point is proving TreeView itself never needs to know
// what a node "means" to behave correctly.
import { describe, it, expect, vi } from 'vitest';
import { TreeView } from '../src/view/TreeView.js';

function makeTree() {
  const container = document.createElement('div');
  const onChange = vi.fn();
  const tree = new TreeView(container, onChange);
  return { tree, container, onChange };
}

describe('TreeView rendering', () => {
  it('shows an empty-state message with no nodes', () => {
    const { tree, container } = makeTree();
    tree.render([]);
    expect(container.textContent).toContain('Пусто');
  });

  it('renders a heading node as a non-interactive label, not a row', () => {
    const { tree, container } = makeTree();
    tree.render([{ id: 'h', heading: true, label: 'Section (2)' }]);
    const heading = container.querySelector('.layers-group-heading');
    expect(heading.textContent).toBe('Section (2)');
    expect(container.querySelector('.layers-row')).toBeNull();
  });

  it('renders a row with the label text and the selected class when node.selected is true', () => {
    const { tree, container } = makeTree();
    tree.render([{ id: 'a', label: 'A', selected: true }]);
    const row = container.querySelector('.layers-row');
    expect(row.classList.contains('selected')).toBe(true);
    expect(row.querySelector('.layers-row-label').textContent).toBe('A');
  });

  it('an unselected row has no selected class', () => {
    const { tree, container } = makeTree();
    tree.render([{ id: 'a', label: 'A', selected: false }]);
    expect(container.querySelector('.layers-row').classList.contains('selected')).toBe(false);
  });

  it('only renders children while expanded', () => {
    const { tree, container } = makeTree();
    const node = { id: 'a', label: 'A', expandable: true, expanded: false, children: [{ id: 'b', label: 'B' }] };
    tree.render([node]);
    expect(container.textContent).not.toContain('B');

    node.expanded = true;
    tree.render([node]);
    expect(container.textContent).toContain('B');
  });

  // This round's tree-layout brief: the expand/collapse toggle moves to the RIGHT of the label
  // (appended after it); the drag-grip stays on the LEFT (appended before it, unchanged) — a node is
  // either a togglable group or a draggable leaf, never both (see this class's own header comment), so
  // each case is checked against its own row.
  it('an expandable row renders its toggle AFTER the label, not before', () => {
    const { tree, container } = makeTree();
    tree.render([{ id: 'a', label: 'A', expandable: true, expanded: false }]);
    const row = container.querySelector('.layers-row');
    const children = [...row.children];
    const labelIndex = children.findIndex((el) => el.classList.contains('layers-row-label'));
    const toggleIndex = children.findIndex((el) => el.textContent === '▸');
    expect(labelIndex).toBeGreaterThanOrEqual(0);
    expect(toggleIndex).toBeGreaterThan(labelIndex);
  });

  it('a draggable row still renders its drag-grip BEFORE the label, unchanged', () => {
    const { tree, container } = makeTree();
    tree.render([{ id: 'a', label: 'A', draggable: true }]);
    const row = container.querySelector('.layers-row');
    const children = [...row.children];
    const labelIndex = children.findIndex((el) => el.classList.contains('layers-row-label'));
    const gripIndex = children.findIndex((el) => el.textContent === '⠿');
    expect(labelIndex).toBeGreaterThanOrEqual(0);
    expect(gripIndex).toBeLessThan(labelIndex);
  });

  it('a custom node fully owns its own DOM via the escape hatch, never inspected by TreeView itself', () => {
    const { tree, container } = makeTree();
    let received = null;
    tree.render([{ id: 'c', custom: (el) => { received = el; el.textContent = 'custom!'; } }]);
    expect(received).not.toBeNull();
    expect(container.textContent).toContain('custom!');
  });

  it('renders an action button that calls its own onClick without triggering the row\'s onClick', () => {
    const { tree, container } = makeTree();
    const rowClick = vi.fn();
    const actionClick = vi.fn();
    tree.render([{ id: 'a', label: 'A', onClick: rowClick, actions: [{ icon: '✕', title: 'Delete', onClick: actionClick }] }]);
    container.querySelector('.locations-row-btn').dispatchEvent(new Event('click', { bubbles: true }));
    expect(actionClick).toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
  });
});

describe('TreeView row click', () => {
  it('clicking a row calls its onClick and the tree\'s onChange', () => {
    const { tree, container, onChange } = makeTree();
    const onClick = vi.fn();
    tree.render([{ id: 'a', label: 'A', onClick }]);
    container.querySelector('.layers-row').dispatchEvent(new Event('click', { bubbles: true }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('a row with no onClick is inert — clicking it does nothing and never throws', () => {
    const { tree, container, onChange } = makeTree();
    tree.render([{ id: 'a', label: 'A' }]);
    expect(() => container.querySelector('.layers-row').dispatchEvent(new Event('click', { bubbles: true }))).not.toThrow();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('TreeView expand/collapse toggle', () => {
  it('clicking the toggle calls onToggle and onChange, and never the row\'s own onClick', () => {
    const { tree, container, onChange } = makeTree();
    const onToggle = vi.fn();
    const onClick = vi.fn();
    tree.render([{ id: 'a', label: 'A', expandable: true, expanded: false, onToggle, onClick }]);
    container.querySelector('.layers-row-grip').dispatchEvent(new Event('click', { bubbles: true }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });
});

// Drag-reorder-within-group is tested DOM-free, directly against the plain-object interaction handlers
// TreeView's own row-building code wires as dragover/drop listeners (see TreeView's header comment for
// why: this is the one place the generic contract needs real assertions beyond "the right callback was
// invoked," and driving it through synthetic DragEvents/DataTransfer is far more brittle than calling the
// same handlers a real drop would call).
describe('TreeView drag-reorder-within-group (DOM-free)', () => {
  it('allows a drop with the same dragGroup and a different id, calling onDrop with the dragged id', () => {
    const { tree } = makeTree();
    const onDrop = vi.fn();
    tree._draggedId = 'a';
    tree._draggedGroup = 'kind-x';
    tree._handleDrop({ id: 'b', dragGroup: 'kind-x', onDrop });
    expect(onDrop).toHaveBeenCalledWith('a');
  });

  it('rejects a drop onto itself', () => {
    const { tree } = makeTree();
    const onDrop = vi.fn();
    tree._draggedId = 'a';
    tree._draggedGroup = 'kind-x';
    tree._handleDrop({ id: 'a', dragGroup: 'kind-x', onDrop });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('rejects a drop across two different dragGroups', () => {
    const { tree } = makeTree();
    const onDrop = vi.fn();
    tree._draggedId = 'a';
    tree._draggedGroup = 'kind-x';
    tree._handleDrop({ id: 'b', dragGroup: 'kind-y', onDrop });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('rejects a drop when nothing is currently being dragged', () => {
    const { tree } = makeTree();
    const onDrop = vi.fn();
    tree._handleDrop({ id: 'b', dragGroup: 'kind-x', onDrop });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('rejects a drop when dragGroup is undefined — nodes opt out of reordering entirely by omitting it', () => {
    const { tree } = makeTree();
    const onDrop = vi.fn();
    tree._draggedId = 'a';
    tree._draggedGroup = undefined;
    tree._handleDrop({ id: 'b', dragGroup: undefined, onDrop });
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('clears drag state after every drop, allowed or not', () => {
    const { tree } = makeTree();
    tree._draggedId = 'a';
    tree._draggedGroup = 'kind-x';
    tree._handleDrop({ id: 'b', dragGroup: 'kind-x', onDrop: () => {} });
    expect(tree._draggedId).toBeNull();
    expect(tree._draggedGroup).toBeUndefined();
  });
});

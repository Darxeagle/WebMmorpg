// Generic tree-list renderer shared by every tab (Round 2 of the map-editor city-generation brief —
// collapses the old LayersView (Gameplay/Visual) and LocationsPanelView (Locations) into ONE rendering
// component). Originally fed by three per-tab adapters (GameplayTreeAdapter, VisualTreeAdapter,
// LocationsTreeAdapter); Round 3 merged Visual into Gameplay (now labeled/ordered as the "Location" tab,
// alongside "World" — the old Locations view), leaving GameplayTreeAdapter/LocationsTreeAdapter as the
// two adapters today. The point of the split still holds: this file must never branch on a domain concept
// (a shape's kind, a cell's zone type, a city, a location) — it only ever reads the generic TreeNode
// fields documented below. Everything domain-specific lives in the adapter that BUILDS the node data;
// adding another tab later only means writing another adapter, never touching this file.
//
// TreeNode shape (every field optional except `id`):
//   id          - string, stable for this node's lifetime. Doesn't need to be globally unique across the
//                 whole tree (this class never indexes by it) — only used as the drag payload (see
//                 draggable/onDrop below) and, incidentally, as a natural React-less "same thing"
//                 identity for whatever the adapter itself uses it for (e.g. tools.selectedId).
//   label       - row text. Ignored when `custom` is set.
//   title       - tooltip text; defaults to `label`.
//   heading     - true: renders as a non-interactive section label (see LayersView's old
//                 `layers-group-heading`), not a row — no click/drag/children.
//   selected    - true: row gets the `.selected` highlight. The adapter decides what "selected" means
//                 (tools.selectedId equality, an active location id, whatever) — this class just reads
//                 the flag.
//   swatch      - CSS color string: renders a small color dot before the label (see LocationsTreeAdapter).
//   actions     - [{ icon, title, onClick }] — small buttons rendered after the label (rename/delete/etc).
//   onClick     - called when the row itself is clicked; omit for a non-clickable row (e.g. a City node
//                 with nothing generated yet still wants a click — give it one; a plain grouping row
//                 that's only ever toggled, never selected, should omit this).
//   expandable  - true: shows a ▸/▾ toggle before the label instead of a drag grip.
//   expanded    - whether `children` are currently rendered (the adapter owns this state — see e.g.
//                 GameplayTreeAdapter's own `_expanded` Set — this class is stateless across renders
//                 apart from the transient drag bookkeeping below).
//   onToggle    - called when the expand/collapse arrow is clicked.
//   children    - TreeNode[], rendered indented one level deeper, only while `expanded` is true.
//   draggable   - true: row can be picked up to reorder (ignored if `expandable` is also true — a node
//                 is either a togglable group or a draggable leaf, never both, in every adapter so far).
//   dragGroup   - opaque string; a drop is only ever accepted from another row with the exact same
//                 dragGroup (and a different id) — this class never interprets the string itself, so an
//                 adapter can scope reordering however finely it needs (by shape kind, by kind+cell,
//                 by section heading — see each adapter's own comment for why it picked what it did).
//   onDrop      - (draggedId) => void, called on the row a same-dragGroup row was dropped onto.
//   custom      - (container: HTMLElement) => void — full escape hatch: the adapter builds this row's
//                 entire DOM itself. This is the ONLY way a node's rendering can depend on a domain
//                 concept, and even then only inside the adapter's own callback, never in this class.
//   className   - extra class(es) appended to the row wrapper.
export class TreeView {
  constructor(container, onChange) {
    this.el = container;
    this.onChange = onChange ?? (() => {});
    this._draggedId = null;
    this._draggedGroup = undefined;
  }

  render(nodes) {
    this.el.innerHTML = '';
    if (!nodes || nodes.length === 0) {
      this.el.innerHTML = '<div class="empty">Пусто</div>';
      return;
    }
    for (const node of nodes) this._renderNode(node, 0);
  }

  _renderNode(node, depth) {
    if (node.custom) {
      const wrap = document.createElement('div');
      node.custom(wrap);
      this.el.appendChild(wrap);
      return;
    }
    if (node.heading) {
      const heading = document.createElement('div');
      heading.className = 'layers-group-heading';
      heading.textContent = node.label ?? '';
      this.el.appendChild(heading);
      return;
    }
    this.el.appendChild(this._row(node, depth));
    if (node.expanded && node.children) {
      for (const child of node.children) this._renderNode(child, depth + 1);
    }
  }

  _row(node, depth) {
    const row = document.createElement('div');
    row.className = 'layers-row' + (node.selected ? ' selected' : '') + (node.className ? ` ${node.className}` : '');
    row.title = node.title ?? node.label ?? '';

    // Fixed-width gutter, ALWAYS rendered first regardless of whether this row is draggable — holds the
    // grip when there is one, empty otherwise. This is what actually keeps every row's grip in one
    // column no matter its depth (a draggable row's grip always sits at the same x, the gutter's own
    // position) WHILE keeping same-depth siblings' labels aligned with each other too, draggable or not
    // (a cell's label and its draggable child's label, both depth 1, land at the same x) — depth
    // indentation is applied by a separate spacer AFTER the gutter, uniformly for every row, so the
    // gutter's own position never moves with depth and the label's position never depends on whether
    // the row happens to have a grip.
    const gutter = document.createElement('span');
    gutter.className = 'layers-row-gutter';
    if (node.draggable) {
      const grip = document.createElement('span');
      grip.className = 'layers-row-grip';
      grip.textContent = '⠿';
      grip.setAttribute('aria-hidden', 'true');
      gutter.appendChild(grip);
    }
    row.appendChild(gutter);

    if (depth > 0) {
      const indent = document.createElement('span');
      indent.style.width = `${depth * 16}px`;
      indent.style.flexShrink = '0';
      indent.setAttribute('aria-hidden', 'true');
      row.appendChild(indent);
    }

    if (node.swatch) {
      const swatch = document.createElement('span');
      swatch.className = 'locations-swatch';
      swatch.style.background = node.swatch;
      row.appendChild(swatch);
    }

    const label = document.createElement('span');
    label.className = 'layers-row-label';
    label.textContent = node.label ?? '';
    row.appendChild(label);

    if (node.expandable) {
      const toggle = document.createElement('span');
      toggle.className = 'layers-row-grip';
      toggle.textContent = node.expanded ? '▾' : '▸';
      toggle.title = node.expanded ? 'Свернуть' : 'Развернуть';
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        this._handleToggle(node);
      });
      row.appendChild(toggle);
    }

    for (const action of node.actions ?? []) {
      const btn = document.createElement('button');
      btn.className = 'locations-row-btn';
      btn.textContent = action.icon;
      btn.title = action.title ?? '';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        action.onClick();
      });
      row.appendChild(btn);
    }

    if (node.onClick) row.addEventListener('click', () => this._handleRowClick(node));

    row.draggable = !!node.draggable;
    if (node.draggable) {
      row.addEventListener('dragstart', (e) => {
        this._draggedId = node.id;
        this._draggedGroup = node.dragGroup;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', node.id); // required by some browsers to permit the drag
        row.classList.add('dragging');
      });
      row.addEventListener('dragend', () => {
        this._draggedId = null;
        this._draggedGroup = undefined;
        row.classList.remove('dragging');
      });
    }
    if (node.onDrop) {
      row.addEventListener('dragover', (e) => {
        if (this._dropAllowed(node)) {
          e.preventDefault(); // required to signal this row accepts the drop
          row.classList.add('drag-over');
        }
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        this._handleDrop(node);
      });
    }

    return row;
  }

  // ---- interaction handlers, deliberately split out from the DOM-building code above so the whole
  // generic contract (click/toggle/drag-reorder-within-group) is unit-testable against plain node
  // objects, with no real `document`/DOM event needed at all — same "fake objects over a real
  // environment" convention this repo's controller tests already follow (see e.g.
  // LocationsController.test.js's fakeMap/fakeIo). `render()` above just wires these as event listeners
  // for real usage; tests call them directly. ----

  _handleRowClick(node) {
    node.onClick?.();
    this.onChange();
  }

  _handleToggle(node) {
    node.onToggle?.();
    this.onChange();
  }

  _dropAllowed(node) {
    return !!this._draggedId && this._draggedId !== node.id && node.dragGroup !== undefined && this._draggedGroup === node.dragGroup;
  }

  _handleDrop(node) {
    const draggedId = this._draggedId;
    const allowed = this._dropAllowed(node);
    this._draggedId = null;
    this._draggedGroup = undefined;
    if (!allowed) return;
    node.onDrop(draggedId);
  }
}

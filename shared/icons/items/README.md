# Item icons

One 256x256 PNG per item template of `dion_world`, named `<templateId>_<slug>.png` (ids 1-43 as in
`shared/maps/dion_world/location-data.json`). Full-bleed hand-painted look (Lineage 2 style item artwork), each item with
its own background colour. Meant to be shown at 48-80 px in an inventory slot.

Generated locally with ComfyUI, Z-Image Turbo, 768x768 then trimmed to 256x256 with a 2 px dark edge. The full prompt of
each icon (shape, colours, background) is in `prompts.json`; the seed of icon N is `7000 + N`. Nothing in a client loads
these files yet: the clients still use the emoji table (`clientJS/src/logic/itemIcons.js`).

Icons 82 (Nettle Stick) and 83 (Nettle Leaf) were added on 2026-11-07 the same way (Z-Image Turbo, 768 px raw, 256 px with the 2 px edge (8, 6, 4));
their seeds are in `prompts.json` (`seed`), not `7000 + N`.

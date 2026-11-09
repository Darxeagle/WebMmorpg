// OWNER: G. One file per extra ShapeSpec type (ridge, arc, edgeBand, massif, ragged, sector ...). A file calls registerShapeType(name, def)
// from ../shapeRegistry.js when it is imported; import it here and nowhere else (defs/index.js imports this file, shapeSpec.js is never edited).
// See tools/map-agent/R2_PLUMBING.md ("How to add a shape type"). Documented in ../README.shapes.md.

import './ragged.js';
import './ridge.js';
import './arc.js';
import './edgeBand.js';
import './massif.js';
import './sector.js';
import './circle.js';
import './contour.js';
import './irregular.js';

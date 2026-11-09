import { EditorController } from './controller/EditorController.js';

const canvas = document.getElementById('editor-canvas');
const editor = new EditorController(canvas);
editor.start();

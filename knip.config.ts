import { defineKnipConfig } from '@visorian/code-standards/knip'

export default defineKnipConfig({
  // Preserve the public API re-exported by the copy-able diagram library (docs/library.md).
  mode: 'library',
  entry: [
    // Bundled into skills/diagram-canvas/canvas.js by build:canvas.
    'server/canvas.ts',
    // Public entry point of the copy-able diagram library (docs/library.md).
    'src/diagram/index.ts',
  ],
  // Generated skill bundle committed next to SKILL.md.
  ignore: ['skills/diagram-canvas/canvas.js'],
})

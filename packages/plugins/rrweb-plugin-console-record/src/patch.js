// Bundle only the shared helpers, not the prebuilt recorder and player.
// The adjacent declaration keeps TypeScript within this project's rootDir.
import { patch, restoreArrayFrom } from '../../../rrweb/src/record-utils';

// Importing rrweb used to run this repair even when the plugin loaded first.
restoreArrayFrom();

export { patch };

// Kept for the promotion watcher of an older version, which reads this text in the package it starts: the line that
// declares heldFrames says that this version delivers the commands and approvals that waited (HYPER-59).
import { heldFrames as moved } from './web-waiting.mjs'

export * from './web-waiting.mjs'
export function heldFrames(options) { return moved(options) }

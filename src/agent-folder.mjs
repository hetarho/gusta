// The temporary folder of one agent run and the file in it that names the process it belongs to. The always-on server removes
// the folder of a dead owner (host-sweep.mjs).
export const AGENT_FOLDER = 'gusta-agent-'
export const OWNER_FILE = 'owner.pid'

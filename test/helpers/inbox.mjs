// The options of `vibe inbox add` for a line whose text a test does not look at: `...said('detail')`,
// and the text that line is saved with: saidText('detail').
import { gradedText } from '../../src/inbox-level.mjs'

export const said = (detail, about = 'upkeep') => ({ about, why: 'the owner must choose', result: 'the product follows the choice', detail })
export const saidText = (detail, about = 'upkeep') => gradedText(about, said(detail, about))

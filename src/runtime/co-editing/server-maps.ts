// Names the maps only the site's server writes in a shared text, so a window can tell the server's changes from someone's typing.
import { HOLD } from './held'
import { OUTSIDE } from './replaced'
import { STORED } from './stored'

export const TAKEN = 'cwa:taken'
export const SAVING = 'cwa:saving'
export const SERVER_MAPS = [STORED, OUTSIDE, HOLD, TAKEN, SAVING]

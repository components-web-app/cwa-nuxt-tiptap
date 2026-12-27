import { expect, test } from 'vitest'
import { CUT_REASON, GONE_REASON } from '../../co-editing/shared-text'
import { SESSION_CLOSES } from './closes'

test('a window cut from an op and one whose text is gone read the reasons the server closes them with', () => {
  expect([SESSION_CLOSES.cut.reason, SESSION_CLOSES.gone.reason]).toEqual([CUT_REASON, GONE_REASON])
})

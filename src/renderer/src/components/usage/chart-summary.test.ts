import { describe, expect, it } from 'vitest'
import { chartSummary } from './chart-summary'

describe('chartSummary', () => {
  it('names the highest point and how much of the range has activity', () => {
    expect(
      chartSummary(
        [
          { label: 'Dec 1', value: 4, text: '4 prompts' },
          { label: 'Dec 2', value: 0, text: '0 prompts' },
          { label: 'Dec 3', value: 9, text: '9 prompts' }
        ],
        'day'
      )
    ).toBe('Highest: Dec 3, 9 prompts. 2 of 3 days have activity.')
  })

  it('takes the first of two equal peaks', () => {
    expect(
      chartSummary(
        [
          { label: '9 AM', value: 2, text: '2 prompts' },
          { label: '10 AM', value: 2, text: '2 prompts' }
        ],
        'hour'
      )
    ).toBe('Highest: 9 AM, 2 prompts. 2 of 2 hours have activity.')
  })

  it('agrees in number for one active and one shown', () => {
    expect(chartSummary([{ label: 'Dec 3', value: 1, text: '1 prompt' }], 'day')).toBe(
      'Highest: Dec 3, 1 prompt. 1 of 1 day has activity.'
    )
  })

  it('says a quiet range is quiet', () => {
    expect(chartSummary([{ label: 'Dec 3', value: 0, text: '0 prompts' }], 'day')).toBe(
      'No activity.'
    )
    expect(chartSummary([], 'hour')).toBe('No activity.')
  })
})

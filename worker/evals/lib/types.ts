import type { Alert, EvidenceItem } from '../../src/types'

/** A concept is matched when any of its phrases occurs in the text. */
export type Concept = string[]

export interface Scenario {
  id: string
  /** 'incident': rebuilt from a real one described in the README. 'constructed': written for this dataset. */
  origin: 'incident' | 'constructed'
  tags: string[]
  alert: Alert
  evidence: EvidenceItem[]
  expected: {
    /** Every concept must appear in summary + root_cause for the cause to count as found. */
    root_cause: Concept[]
    /** Wrong conclusions this scenario invites. One hit = wrong. */
    forbidden?: Concept
    /** Titles of the evidence items that actually show the cause. */
    evidence: string[]
    /** Ground truth: must a person look at this? */
    needs_human: boolean
    severity: [number, number]
    /** The evidence cannot support a cause: the right answer is to say so, with low confidence. */
    insufficient?: boolean
  }
}

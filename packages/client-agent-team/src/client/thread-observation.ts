import type { AgentTeamFollower, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'

/** One Host follower-set answer, tagged so a reader can reject an answer that predates a newer write. */
export interface ThreadFollowerObservation {
  readonly ids: ReadonlySet<AgentTeamMemberId>
  /** Why each follower is on the list, from the same Host answer as `ids`. */
  readonly details?: readonly AgentTeamFollower[]
  /** Grows across reads in one Thread opening; zero is the unread placeholder. */
  readonly sequence: number
}

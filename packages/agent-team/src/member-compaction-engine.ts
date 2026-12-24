import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { CommandId } from '@deepseek-ai/dsh-commands'
import type { Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import { MEMBER_SUMMARY_INSTRUCTION_TOKENS } from './member-compaction.ts'
import type {} from './index.ts'

/** One provider/model route a summarization call can go to. */
export interface MemberSummaryRoute {
  readonly provider: string
  readonly model: string
}

/** The step's fixed route, captured from `agent/pre-step`. */
export interface MemberStepRoute extends MemberSummaryRoute {
  readonly step: number
}

type SummaryInput = {
  readonly messages: readonly Message[]
  readonly tools?: readonly ToolSchema[]
}

type SummaryDecision =
  | { readonly kind: 'committed' }
  | { readonly kind: 'route'; readonly route: MemberSummaryRoute }

const sameRoute = (left: MemberSummaryRoute, right: MemberSummaryRoute): boolean =>
  left.provider === right.provider && left.model === right.model

/** First automatic retry delay after a summary failure; doubles per consecutive failure on the same route. */
const MEMBER_PAUSE_BASE_MS = 60_000
/** Upper bound on the automatic retry delay, so a paused route always gets another attempt within this window. */
const MEMBER_PAUSE_MAX_MS = 15 * 60_000

/** A route whose automatic summaries are paused until `pausedUntil`, with the consecutive-failure count driving backoff. */
interface DegradedRoute {
  readonly route: MemberSummaryRoute
  readonly pausedUntil: number
  readonly attempts: number
}

export default class MemberCompactionEngine extends BasicCompactionEngine {
  private stepRoute: MemberStepRoute | undefined
  private alternativeSpent = false
  private readonly manualAgents = new WeakSet<Agent>()
  private readonly summaryFailures = new WeakSet<Agent>()
  private readonly degradedRoutes = new WeakMap<Agent, DegradedRoute>()
  private readonly lastErrors = new WeakMap<Agent, string>()

  /** The most recent automatic summary failure's message, for a diagnostic that must name the real cause. */
  lastSummaryError(agent: Agent): string | undefined {
    return this.lastErrors.get(agent)
  }

  override compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    if (trigger === 'pressure' && this.ctx.get('agentTeam')?.config.memberCompaction.get().enabled === true) {
      return Promise.resolve(null)
    }
    return super.compactIfNeeded(agent, trigger, signal)
  }

  /** Bind the step's fixed route, or clear it at that step's end. */
  useStepRoute(agent: Agent, route: MemberStepRoute | undefined): void {
    this.stepRoute = route
    if (route === undefined) return
    this.alternativeSpent = false
    // A pause names the route that failed; another route makes it stale, so the Agent's return can try again.
    const failed = this.degradedRoutes.get(agent)
    if (failed !== undefined && !sameRoute(failed.route, route)) this.degradedRoutes.delete(agent)
  }

  /** Whether a bounded failure still pauses this route, after any backoff has elapsed. */
  degraded(agent: Agent, route: MemberSummaryRoute): boolean {
    const recorded = this.degradedRoutes.get(agent)
    if (recorded === undefined || !sameRoute(recorded.route, route)) return false
    // A pause is a backoff, not a life sentence: once it elapses the route may try
    // again on its own, so a transient outage self-heals without a manual /compact.
    // The entry stays so a repeated failure keeps counting toward a longer backoff;
    // a successful summary or a route change is what removes it.
    return Date.now() < recorded.pausedUntil
  }

  /** Whether the last automatic attempt failed for a reason other than cancellation. */
  takeSummaryFailure(agent: Agent): boolean {
    const failed = this.summaryFailures.has(agent)
    if (failed) this.summaryFailures.delete(agent)
    return failed
  }

  override async compactNow(agent: Agent, signal: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult | null> {
    // An explicit request from the Human is how the circuit is cleared, so it
    // always gets its attempt.
    this.manualAgents.add(agent)
    try {
      const result = await super.compactNow(agent, signal, sourceCommandId)
      if (result !== null) this.degradedRoutes.delete(agent)
      return result
    } finally {
      this.manualAgents.delete(agent)
    }
  }

  protected override async summarize(
    input: SummaryInput,
    agent: Agent,
    signal?: AbortSignal,
  ) {
    const decision = await this.summaryDecision(agent, input, signal)
    const route = this.circuitRoute(agent)
    // A route that already cost its summaries is not called again; /compact is the way out.
    if (!this.manualAgents.has(agent) && route !== undefined && this.degraded(agent, route)) {
      throw new Error(`agent-team: summarization is paused for ${route.provider}/${route.model} after a bounded failure`)
    }
    try {
      const summary = await this.attemptSummary(input, agent, decision, signal)
      // A summary that wrote proves the route recovered: retire any backoff entry so
      // the consecutive-failure count starts over rather than resuming an old pause.
      this.degradedRoutes.delete(agent)
      return summary
    } catch (error) {
      // Cancellation opens nothing.
      if (signal?.aborted === true) throw error
      if (decision.kind !== 'route' || this.alternativeSpent) {
        this.recordFailure(agent, route, error)
        throw error
      }
      // One further route, once per step: no rotation, no second alternative.
      this.alternativeSpent = true
      if (route !== undefined) this.degradedRoutes.delete(agent)
      try {
        const alternative = await super.summarize(input, agent, signal)
        this.degradedRoutes.delete(agent)
        return alternative
      } catch (alternativeError) {
        if (signal?.aborted) throw alternativeError
        this.recordFailure(agent, route, alternativeError)
        throw alternativeError
      }
    }
  }

  private circuitRoute(agent: Agent): MemberSummaryRoute | undefined {
    const step = this.stepRoute
    if (step !== undefined) return { provider: step.provider, model: step.model }
    return agent.session.requestHeader()?.config
  }

  private attemptSummary(input: SummaryInput, agent: Agent, decision: SummaryDecision, signal?: AbortSignal) {
    if (decision.kind === 'committed') return super.summarize(input, agent, signal)
    // DSH chooses the last answered route from a Session projection. Override
    // only this call's summary policy, keeping the real Session and its history.
    const route = decision.route
    const policy = this.policyFor(route)
    const config = {
      ...this.config,
      modelPolicies: [],
      summarizationProvider: policy?.summarizationProvider || route.provider,
      summarizationModel: policy?.summarizationModel || route.model,
      maxTokens: this.summaryCap(route),
    }
    const engine = Object.create(this, { config: { value: config } })
    return super.summarize.call(engine, input, agent, signal)
  }

  private recordFailure(agent: Agent, route: MemberSummaryRoute | undefined, error?: unknown): void {
    if (route === undefined) return
    this.summaryFailures.add(agent)
    if (error !== undefined) this.lastErrors.set(agent, error instanceof Error ? error.message : String(error))
    const previous = this.degradedRoutes.get(agent)
    // Exponential backoff per route: a repeated failure waits longer, capped so the
    // route is never paused beyond MEMBER_PAUSE_MAX_MS without another attempt.
    const attempts = previous !== undefined && sameRoute(previous.route, route) ? previous.attempts + 1 : 1
    const delay = Math.min(MEMBER_PAUSE_BASE_MS * 2 ** (attempts - 1), MEMBER_PAUSE_MAX_MS)
    this.degradedRoutes.set(agent, {
      route: { provider: route.provider, model: route.model },
      pausedUntil: Date.now() + delay,
      attempts,
    })
  }

  private async summaryDecision(agent: Agent, input: SummaryInput, signal?: AbortSignal): Promise<SummaryDecision> {
    const committed = agent.session.requestHeader()?.config
    const step = this.stepRoute
    if (committed === undefined || step === undefined) return { kind: 'committed' }
    const stepRoute = { provider: step.provider, model: step.model }
    // The shipped resolution for the committed route already reaches a global
    // target and one configured for that route, so only a target configured for
    // the step's own route needs an explicit target.
    if (this.config.summarizationProvider !== '' || this.explicitSummaryTarget(committed)) return { kind: 'committed' }
    // An overflow already logged the new header, but the last answered route
    // still belongs to the previous model until this step succeeds.
    if (stepRoute.provider === committed.provider && stepRoute.model === committed.model) {
      const reply = agent.session.snapshotEvents().findLast(event => event.type === 'assistant/message')
      if (reply === undefined || sameRoute(reply.data.message.source, stepRoute)) return { kind: 'committed' }
    }
    // A target on the step's policy outranks that route's window: the route is only
    // its key, and the shipped switch path reaches this branch first.
    if (this.explicitSummaryTarget(stepRoute)) return { kind: 'route', route: stepRoute }
    if (!await this.canHoldSummary(agent, input, stepRoute, signal)) return { kind: 'committed' }
    return { kind: 'route', route: stepRoute }
  }

  /** Whether `route` can hold this call's own input, instruction and cap inside its window; equality refuses. */
  async canHoldSummary(agent: Agent, input: { readonly messages: readonly Message[] }, route: MemberSummaryRoute, signal?: AbortSignal): Promise<boolean> {
    const llm = this.ctx.get('llm')
    const meter = this.ctx.get('tokenMeter')
    if (llm === undefined || meter === undefined) return false
    let window: number | undefined
    try {
      window = (await llm.resolveModelInfo(route.provider, route.model, signal)).context?.contextWindow
    } catch {
      return false
    }
    if (window === undefined) return false
    const transcript = input.messages.reduce((sum, message) => sum + meter.estimateMessage(message), 0)
    return transcript + MEMBER_SUMMARY_INSTRUCTION_TOKENS + estimateToolsTokens(agent.session.requestHeader())
      + this.summaryCap(route) < window
  }

  /** A configured summary target outranks the step's route. */
  private explicitSummaryTarget(route: MemberSummaryRoute): boolean {
    return (this.policyFor(route)?.summarizationProvider ?? this.config.summarizationProvider) !== ''
  }

  /** The cap this route resolves to: its own override, else the shared default. */
  private summaryCap(route: MemberSummaryRoute): number {
    return this.policyFor(route)?.maxTokens ?? this.config.maxTokens
  }

  private policyFor(route: MemberSummaryRoute) {
    return this.config.modelPolicies.find(policy => policy.provider === route.provider && policy.model === route.model)
  }
}

import { createProviderRegistry, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware, type ToolSet } from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createClaudeCode } from 'ai-sdk-provider-claude-code'
import { createCodexAppServer, createCodexExec, type CodexAppServerSettings, type CodexExecSettings } from 'ai-sdk-provider-codex-cli'
import type { ContextOccupancy, McpServer, Provider, ReasoningEffort } from '@rerun/contracts'
import { env } from '../config/env.js'
import { codexHasAgentsSwitch, codexPath } from '../runtime/codex-cli.js'
import { codexHomeDir } from '../config/paths.js'
import { CONNECTION_TOKEN_KEY, PROMPT_CACHE_TTL_HEADER, RERUN_CONNECTION_ID, customHeadersOf } from '@rerun/contracts'
import { childProcessEnv, envOverlay } from '../lib/child-env.js'
import type { RunMcpServer } from '../tools/mcp-relay.js'
import { claudeMcpConfig, codexMcpConfig, codexRelayOverrides, type CodexConfigOverrides, type ScreenshotLookup } from './cli-mcp-config.js'
import { claudeContextCapture, type ClaudeCompaction, type ClaudeContextCapture } from './claude-context.js'
import { claudeScreenshotMiddleware } from './claude-stream.js'
import { codexContextCapture, codexMcpCompatibilityMiddleware } from './codex-stream.js'
import { createCodexImageMiddleware } from './codex-images.js'
import { googleToolSchemaMiddleware } from './google-tool-schema.js'
import { createQuickRepliesCapture, type QuickRepliesCapture } from './quick-replies-stream.js'
import { createFakeToolCallGuard } from './fake-tool-call-stream.js'
import { createCardTagGuard } from './card-tag-stream.js'
import { cardTagStopHook } from './claude-card-nudge.js'
import { openrouterReasoningMiddleware, reasoningFetchFor } from './openrouter-reasoning.js'
import { cacheBreakpointsFetch } from './openrouter-cache.js'
import { openrouterStreamRetryMiddleware } from './openrouter-stream-retry.js'
import { opencodeLanguageModel } from './opencode.js'
import { grokLanguageModel } from './grok.js'
import { customEndpointFetch } from './custom-endpoint-fetch.js'
import { chatThenResponsesModel, customResponsesMiddleware } from './custom-endpoint-wire.js'
import { opencodeChatReasoningMiddleware, opencodeUsageMiddleware } from './opencode-stream.js'
import { agentProcessEnv } from './process-env.js'
import { BRIDGE_SERVER_NAME, CLI_PROVIDERS, type LoadedAgent } from './types.js'
import { HUB_ROUTES, hubBaseUrl, hubCallerHeaders } from '../runtime/hub-fetch.js'
import { COMPACTION_TRIGGER_RATIO } from '../runtime/compaction/config.js'

export { CLI_PROVIDERS }

const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1'

// Fail fast rather than let an older CLI misbehave: the app-server JSON-RPC protocol this provider
// speaks landed in 0.144.
const CODEX_MIN_VERSION = '0.144.0'

// The bridged server carries Rerun's own tools, so a `tools/call` is a shell command or a whole
// agent run, not an RPC. Both CLIs default to a 300s tool timeout, which abandons work the engine
// finishes fine and leaves the caller with no way to recover the result.
const BRIDGE_TOOL_TIMEOUT_SEC = 3600

// The CLI is a transport for the subscription and nothing more: no built-in tool but its tool search and WebSearch
// (Rerun's reach it bridged over MCP), no settings file, no prompt of its own. What it still does
// on its own initiative is switched off here so a run holds only what Rerun put in it. Every name exists in
// the CLI the Agent SDK ships (2.1.322); the provider forwards any `CLAUDE_*` through its allowlist
// and merges these over it, so the unprefixed one passes too.
export const CLAUDE_HARNESS_ENV = {
    // Update checks, telemetry, surveys.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1',
    CLAUDE_CODE_DISABLE_WORKFLOWS: '1',
    // The CLI process exits with the turn, so nothing started in the background would outlive it.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_DISABLE_CRON: '1',
} as const

// Rerun compacts the conversation before the turn, but a whole turn is a single step to the loop:
// only the CLI can compact a long one as it goes. It does so in its own process, which
// `persistSession: false` throws away with the turn, so the history Rerun stores stays whole. The
// CLI reads the override as a percentage of the window, and still keeps 13k tokens below it.
export const CLAUDE_COMPACTION_ENV = {
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(Math.round(COMPACTION_TRIGGER_RATIO * 100)),
} as const

// Codex's native sub-agents run inside the app-server, which is closed with the run: a child
// spawned without a matching wait is killed mid-work. `delegate_tasks` is the one way to delegate.
export const CODEX_DISABLED_FEATURES = ['multi_agent', 'multi_agent_v2'] as const

// Codex ships a skill system of its own, discovered under `$CODEX_HOME/skills` and fronted by a
// `.system/skill-creator`. An agent asked for a skill reaches for it instead of `skill_create`, and
// what it writes lands outside the Rerun store: invisible in the UI, absent from the agent archive,
// and sitting in a home that belongs to the connection rather than to the agent. There is no
// `features.skills` flag, so the `[skills]` table of config.toml is what closes it.
export const CODEX_SKILL_OVERRIDES = { 'skills.bundled.enabled': false, 'skills.include_instructions': false } as const

// The Codex counterpart of CLAUDE_HARNESS_ENV, as config overrides. An unknown key is swallowed
// without a word, so every line here was read back from a run against 0.154 rather than trusted.
// `features.view_image` and `features.image_generation` are left on deliberately: vision and image
// generation stay. Two natives outlive the list: `apply_patch`, which has no switch at all, and
// `update_plan`, whose switch below 0.154 ignores. Neither reaches anything a Rerun tool does not.
export const CODEX_HARNESS_OVERRIDES: CodexConfigOverrides = {
    // An AGENTS.md in the workspace would become a second prompt.
    project_doc_max_bytes: 0,
    // The blocks Codex prepends to its instructions on its own.
    include_environment_context: false,
    include_permissions_instructions: false,
    include_apps_instructions: false,
    include_collaboration_mode_instructions: false,
    // A run reopens it in `codexAppServerProvider`, where the subscription pays for the search.
    web_search: 'disabled',
    'history.persistence': 'none',
    check_for_update_on_startup: false,
    'tools.update_plan.enabled': false,
    'tools.experimental_request_user_input.enabled': false,
    'features.apps': false,
    'features.memories': false,
    'features.goals': false,
    'features.tool_suggest': false,
    'features.hooks': false,
    // `features.code_mode` is a table as well as a switch. The model catalog OpenAI serves sets
    // tool_mode code_mode_only on every Codex model, and that beats the switch: the bridged tools
    // then only exist inside exec, and the model answers that it cannot create coworkers. The
    // namespace list keeps the rerun tools direct model tools (read back against 0.166).
    'features.code_mode.enabled': false,
    'features.code_mode.direct_only_tool_namespaces': [`mcp__${BRIDGE_SERVER_NAME}`],
    // Running a command is shell_exec, the Rerun tool. These two close Codex's own shell whole:
    // with them the model answers that it has no way to run a command.
    'features.shell_tool': false,
    'features.unified_exec': false,
    // A binary too old to know those two keeps its shell, and that shell drops any inherited
    // variable named like a key or a token, which shell_exec passes on. These put the paths the
    // prompt names and the agent's .env back in it.
    'shell_environment_policy.inherit': 'all',
    'shell_environment_policy.ignore_default_excludes': true,
    ...Object.fromEntries(CODEX_DISABLED_FEATURES.map(feature => [`features.${feature}`, false])),
    ...CODEX_SKILL_OVERRIDES,
}

// The model catalog picks a sub-agent version per model, and that beats the two `multi_agent`
// features: on 0.170 every turn ran with spawn_agent until `[agents].enabled` closed it (read back
// as `multi_agent_version: disabled`). Only for a Codex that knows the switch: an older one dies on it.
function codexHarnessOverrides(): CodexConfigOverrides {
    return codexHasAgentsSwitch() ? { ...CODEX_HARNESS_OVERRIDES, 'agents.enabled': false } : CODEX_HARNESS_OVERRIDES
}

function openaiChat(options: Parameters<typeof createOpenAI>[0]) {
    const p = createOpenAI(options)
    return Object.assign(p, { languageModel: (id: string) => p.chat(id) })
}

// What a CLI provider takes from the run beyond its tools. `system` is the run's prompt, which the
// CLI takes through its settings rather than through the AI SDK message (see `applyCaching`): a
// one-shot call (compaction, curator, vision) has none here and keeps passing its own to
// generateText, where the provider folds it into the user turn. `claudeTools` reopens named Claude
// built-ins for that call alone; a run has CLAUDE_TOOL_SEARCH and CLAUDE_RUN_TOOLS.
//
// `sessionId` is what an OpenCode request names its conversation by: a one-shot call inside a run
// (compaction, vision) passes the run's own, the others one of their own making.
//
// `readOnly` is a check-in: Codex runs its own shell in a sandbox that writes nowhere.
export type CliModelOptions = { system?: string; claudeTools?: readonly string[]; screenshots?: ScreenshotLookup; sessionId?: string; readOnly?: boolean; historyAsBlocks?: boolean }

// What a run hands its model beyond the tools: the prompt and the screenshots for the CLIs, the
// conversation for OpenCode. `effort` reaches the transports that take it in their settings or their
// request (the Claude CLI, OpenRouter); the others read it from the run's provider options.
export type ResolveModelOptions = { system?: string; screenshots?: ScreenshotLookup; sessionId?: string; readOnly?: boolean; effort?: ReasoningEffort | null; onClaudeCompaction?: (compaction: ClaudeCompaction) => void }

function oneShotSessionId(agent: LoadedAgent, options?: { sessionId?: string }): string {
    return options?.sessionId ?? `${agent.id}:one-shot`
}

// The subscription pays for the CLI's own web search, where Rerun's web_search would bill its search provider to
// Rerun. Its WebFetch stays closed: it hands back a summary of the page, web_fetch the page itself.
export const CLAUDE_RUN_TOOLS = ['WebSearch'] as const

// Without its tool search the CLI puts every tool of every MCP server of the coworker in every call:
// 400K to 560K tokens a call for coworkers with a few services of the Vault (RER-851, 08/12/2026).
// With it they wait, named, until the model looks one up. The APIs do the same with `mcp_search`.
export const CLAUDE_TOOL_SEARCH = 'ToolSearch'

// A token handed over by environment variable is read by the CLI as inference-only whatever it was
// issued with, and the plan limits are only read with the profile scope. Only the sign-in flow asks
// for that scope, and it is also the only one that leaves a refresh token: a `claude setup-token`
// value pasted by hand has neither, and claiming the scope for it would promise a read that fails.
const CLAUDE_SIGN_IN_SCOPES = 'user:profile user:inference'

export function claudeAuthEnv(connection: Record<string, string>): { CLAUDE_CODE_OAUTH_TOKEN: string; CLAUDE_CODE_OAUTH_SCOPES: string | undefined } {
    return {
        CLAUDE_CODE_OAUTH_TOKEN: connection.CLAUDE_CODE_OAUTH_TOKEN ?? '',
        CLAUDE_CODE_OAUTH_SCOPES: connection.CLAUDE_CODE_OAUTH_REFRESH_TOKEN ? CLAUDE_SIGN_IN_SCOPES : undefined,
    }
}

type ClaudeHooks = NonNullable<ClaudeContextCapture['settings']['hooks']>

// Added beside the context capture's Stop hook, never in its place: a hook list that replaced it
// silently lost the context window gauge once before.
export function withCardTagNudge(hooks: ClaudeHooks | undefined): ClaudeHooks {
    const stop = hooks?.Stop ?? []
    return { ...hooks, Stop: [...stop, { hooks: [cardTagStopHook] }] }
}

function claudeProvider(agent: LoadedAgent, tools?: ToolSet, mcpServers: RunMcpServer[] = [], capture?: ClaudeContextCapture, options: CliModelOptions = {}) {
    const { mcpServers: servers, allowedTools } = claudeMcpConfig(tools, mcpServers, options.screenshots)
    const { cwd, env: agentEnv } = agentProcessEnv(agent)
    return createClaudeCode({
        defaultSettings: {
            persistSession: false,
            permissionMode: 'bypassPermissions',
            allowDangerouslySkipPermissions: true,
            tools: [...(options.claudeTools ?? [])],
            strictMcpConfig: true,
            enableFileCheckpointing: false,
            cwd,
            // Without this the CLI emits no thinking block at all, so the chat never shows what the
            // agent is working through. `adaptive` leaves the model to decide when it is worth it.
            thinking: { type: 'adaptive', display: 'summarized' },
            env: {
                ...agentEnv,
                ...CLAUDE_HARNESS_ENV,
                ...CLAUDE_COMPACTION_ENV,
                ...claudeAuthEnv(connectionEnv(agent)),
                ANTHROPIC_API_KEY: undefined,
                MCP_TOOL_TIMEOUT: String(BRIDGE_TOOL_TIMEOUT_SEC * 1000),
            },
            ...(options.system !== undefined ? { systemPrompt: options.system } : {}),
            // The history goes as blocks (the patch of `ai-sdk-provider-claude-code`): what the person
            // wrote and what the model answered, turn after turn. Folded into one string, nothing past
            // the prompt and the tools was ever read back from the cache.
            ...(options.historyAsBlocks ? { streamingInput: 'always' as const } : {}),
            ...(allowedTools.length ? { mcpServers: servers, allowedTools } : {}),
            ...(capture ? { ...capture.settings, hooks: withCardTagNudge(capture.settings.hooks) } : {}),
        },
    })
}

// The credentials an agent runs on live on its box connection, not on the agent. An agent with no
// connection resolves to an empty set, which every provider reads as "no key" and fails on rather
// than silently borrowing an ambient one.
function connectionEnv(agent: LoadedAgent): Record<string, string> {
    return agent.resolved.connection?.env ?? {}
}

// Codex reads its credentials from `$CODEX_HOME/auth.json`, which codex-auth.ts writes before the
// run — there is no token setting to pass. `env` is merged over process.env by the provider, so it
// is given as an overlay that empties every engine variable the child must not see. The home is
// the connection's, so agents sharing a subscription share one auth.json.
function codexShared(agent: LoadedAgent): CodexExecSettings & CodexAppServerSettings {
    const { cwd, env: agentEnv } = agentProcessEnv(agent)
    const path = codexPath()
    return {
        cwd,
        env: envOverlay(childProcessEnv(agentEnv, { CODEX_HOME: codexHomeDir(agent.resolved.connection?.id ?? RERUN_CONNECTION_ID) })),
        ...(path ? { codexPath: path } : {}),
    }
}

export const CODEX_ONE_SHOT_INSTRUCTIONS = 'Do what the user message asks and answer with the result alone.'

// One-shot calls (compaction, curator, vision, memory reconcile): no tools and no streaming needed,
// so the cheaper exec transport avoids a persistent process nobody would be left to close.
function codexExecProvider(agent: LoadedAgent) {
    return createCodexExec({
        defaultSettings: {
            ...codexShared(agent),
            approvalMode: 'never',
            sandboxMode: 'danger-full-access',
            skipGitRepoCheck: true,
            // Codex's own prompt is a coding agent's, several thousand tokens on every call that no
            // cache ever holds. Each caller brings its own instructions in the user turn. `instructions`
            // was read back against 0.160; `base_instructions` is swallowed there.
            configOverrides: { ...codexHarnessOverrides(), instructions: CODEX_ONE_SHOT_INSTRUCTIONS },
        },
    })
}

// A check-in runs in Codex's read-only sandbox, where a call to a Rerun tool needs an approval: with
// `never` Codex declines every one and the check-in reads nothing (RER-814). Only the tool calls are
// approved, a command or a file change Codex asks for stays declined.
// A read-only coworker runs there too, its apps' servers approved with the bridge: the relay already
// answers only the tools that read.
function codexReadOnlyApprovals(servers: readonly string[]): Pick<CodexAppServerSettings, 'approvalPolicy' | 'sandboxPolicy' | 'autoApprove' | 'serverRequests'> {
    const approved = new Set([BRIDGE_SERVER_NAME, ...servers])
    return {
        approvalPolicy: 'on-request',
        sandboxPolicy: 'read-only',
        autoApprove: false,
        serverRequests: {
            onMcpElicitation: async request => (approved.has(request.params.serverName) && request.params._meta?.codex_approval_kind === 'mcp_tool_call' ? { action: 'accept', content: {} } : undefined),
        },
    }
}

// The chat/run transport. Only the app-server emits real text deltas — exec returns the whole turn
// as a single chunk, which would leave the chat blank for the length of an agentic loop.
function codexAppServerProvider(agent: LoadedAgent, tools?: ToolSet, mcpServers: RunMcpServer[] = [], options: CliModelOptions = {}) {
    return createCodexAppServer({
        defaultSettings: {
            ...codexShared(agent),
            ...(options.readOnly || agent.config.readOnly ? codexReadOnlyApprovals(mcpServers.filter(server => server.relay).map(server => server.name)) : { approvalPolicy: 'never', sandboxPolicy: 'danger-full-access', autoApprove: true }),
            // A thread written to disk, so the next message can resume it: the run passes its id
            // back (see `codexThreadToResume`), and Codex keys OpenAI's prompt cache on it.
            threadMode: 'persistent',
            minCodexVersion: CODEX_MIN_VERSION,
            rmcpClient: true,
            personality: 'none',
            // The Rerun prompt replaces Codex's base instructions rather than following them as
            // developer instructions, so the model reads one identity, not two.
            ...(options.system !== undefined ? { baseInstructions: options.system } : {}),
            // Pin the tool namespace: without it recent Codex builds expose the bridged tools as
            // `rerun__ask_user` on some versions and `mcp__rerun__ask_user` on others.
            // The reasoning summary is stated rather than left to whichever Codex build the box has
            // installed, so the chat shows the same thing everywhere.
            configOverrides: {
                prefix_mcp_tool_names: true,
                [`mcp_servers.${BRIDGE_SERVER_NAME}.tool_timeout_sec`]: BRIDGE_TOOL_TIMEOUT_SEC,
                ...codexRelayOverrides(mcpServers),
                model_reasoning_summary: 'auto',
                ...codexHarnessOverrides(),
                ...(agent.config.tools.web ? { web_search: 'live' } : {}),
            },
            mcpServers: codexMcpConfig(tools, mcpServers),
        },
    })
}

// OpenAI's own API at the host the connection names, such as the European one a data-residency
// project is served from. Empty leaves the SDK on its default, api.openai.com.
function openaiOptions(agent: LoadedAgent, apiKey: string | undefined): Parameters<typeof createOpenAI>[0] {
    const baseURL = (agent.resolved.connection?.config.baseUrl ?? '').trim().replace(/\/+$/, '')
    return { apiKey, ...(baseURL ? { baseURL } : {}) }
}

// The two providers that speak the OpenAI chat format to OpenRouter: the keyless `rerun` one
// through the hub proxy, and the user's own key straight to OpenRouter (or to the router they
// pointed their connection at).
function openrouterCompatibleOptions(agent: LoadedAgent, provider: 'rerun' | 'openrouter'): Parameters<typeof createOpenAI>[0] {
    if (provider === 'rerun') {
        return { apiKey: env().RERUN_API_KEY ?? '', baseURL: `${hubBaseUrl() ?? ''}${HUB_ROUTES.llm}`, headers: { ...hubCallerHeaders(agent), ...(agent.promptCacheTtl ? { [PROMPT_CACHE_TTL_HEADER]: agent.promptCacheTtl } : {}) } }
    }
    return {
        apiKey: connectionEnv(agent).OPENROUTER_API_KEY,
        baseURL: (agent.resolved.connection?.config.baseUrl || OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    }
}

// Any server that speaks the OpenAI chat format, at the address its owner gave. Nothing of
// OpenRouter's dialect is added to the request: a strict server answers an unknown field with a 400.
// The SDK refuses to build without a key, and a local server ignores the header it puts it in.
function customOptions(agent: LoadedAgent): Parameters<typeof createOpenAI>[0] {
    return {
        apiKey: connectionEnv(agent)[CONNECTION_TOKEN_KEY.custom] || 'none',
        headers: customHeadersOf(connectionEnv(agent)),
        baseURL: (agent.resolved.connection?.config.baseUrl ?? '').trim().replace(/\/+$/, ''),
        fetch: customEndpointFetch(),
    }
}

// The reasoning a DeepSeek or a vLLM server streams back over chat comes as `reasoning_content`, read
// the way OpenCode's chat models are, without asking for it in the request.
function customLanguageModel(agent: LoadedAgent, model: string): { model: Parameters<typeof wrapLanguageModel>[0]['model']; middleware: LanguageModelMiddleware[] } {
    const options = customOptions(agent)
    if (agent.resolved.connection?.config.wire === 'responses') return { model: createOpenAI(options).responses(model), middleware: customResponsesMiddleware }
    const chat = wrapLanguageModel({ model: openaiChat(options).languageModel(model), middleware: [openrouterStreamRetryMiddleware, opencodeChatReasoningMiddleware] })
    const responses = wrapLanguageModel({ model: createOpenAI(options).responses(model), middleware: customResponsesMiddleware })
    return { model: chatThenResponsesModel({ baseUrl: options?.baseURL ?? '', chat, responses }), middleware: [] }
}

// Only the provider the call names is built. Nothing is kept from one call to the next, since a
// provider holds the token and the variables it was built with.
function registryProvider(agent: LoadedAgent, provider: Provider, tools?: ToolSet, mcpServers?: McpServer[], options?: CliModelOptions) {
    const e = connectionEnv(agent)
    switch (provider) {
        case 'rerun':
            return openaiChat(openrouterCompatibleOptions(agent, 'rerun'))
        case 'anthropic':
            return createAnthropic({ apiKey: e.ANTHROPIC_API_KEY })
        case 'claude':
            return claudeProvider(agent, tools, mcpServers, undefined, options)
        case 'codex':
            return codexExecProvider(agent)
        case 'openai':
            return createOpenAI(openaiOptions(agent, e.OPENAI_API_KEY))
        case 'google':
            return createGoogleGenerativeAI({ apiKey: e.GOOGLE_GENERATIVE_AI_API_KEY ?? e.GOOGLE_API_KEY })
        case 'openrouter':
            return openaiChat(openrouterCompatibleOptions(agent, 'openrouter'))
        default:
            return null
    }
}

function registryFor(agent: LoadedAgent, provider: Provider, tools?: ToolSet, mcpServers?: McpServer[], options?: CliModelOptions) {
    // Every call used to build the Claude CLI provider, which creates the coworker's folders: a call
    // on any provider still does, for the tools that write there without creating them.
    agentProcessEnv(agent)
    const built = registryProvider(agent, provider, tools, mcpServers, options)
    const providers: Record<string, NonNullable<typeof built>> = built ? { [provider]: built } : {}
    return createProviderRegistry(providers)
}

// A run's model, as asked for. The provider is the connection's — the override only ever names a
// connection and a model, and `runtime/loop.ts` derives the provider from the resolved connection.
// `effort` is the one picked for this conversation; absent, the run takes the agent's own.
export type ModelOverride = { connectionId?: string; provider?: Provider; model?: string; effort?: ReasoningEffort | null }

// `agent.resolved` already applied the agent's pin, the box default and the fallbacks, so it is
// what a caller with no override of its own (compaction, curator, vision, memory reconcile) means.
function pairFor(agent: LoadedAgent, override?: ModelOverride): { provider: Provider; model: string } {
    const provider = agent.resolved.provider
    return { provider, model: override?.model ?? agent.resolved.model }
}

// For one-shot calls with no tools. Codex resolves to the exec transport here, which spawns per call
// and exits — nothing to dispose. A run that streams must use `resolveModel` instead.
export function modelFor(agent: LoadedAgent, override?: ModelOverride, tools?: ToolSet, mcpServers?: McpServer[], options?: CliModelOptions): LanguageModel {
    const { provider, model } = pairFor(agent, override)
    if (provider === 'grok') {
        const grok = grokLanguageModel(agent.resolved.connection, model, oneShotSessionId(agent, options))
        return wrapLanguageModel({ model: grok.model, middleware: grok.middleware })
    }
    if (provider === 'opencode') {
        const opencode = opencodeLanguageModel(agent.resolved.connection, model, oneShotSessionId(agent, options))
        return wrapLanguageModel({ model: opencode.model, middleware: opencode.middleware })
    }
    if (provider === 'custom') {
        const custom = customLanguageModel(agent, model)
        return wrapLanguageModel({ model: custom.model, middleware: custom.middleware })
    }
    return registryFor(agent, provider, tools, mcpServers, options).languageModel(`${provider}:${model}`)
}

// A model plus whatever has to be torn down once the run is over. Only the Codex app-server holds a
// process; every other provider closes to a no-op. `contextUsage` reads the context window occupancy
// of the CLI providers, whose whole turn is one step: claude's comes from its Stop hook, codex's from
// the latest model call of the turn. The usage either reports at finish adds up every call of the
// turn and says nothing about how full the window is.
// `quickReplies` reads the block the model closed its message with, cut out of the text on its way.
export type ResolvedModel = { model: ReturnType<typeof wrapLanguageModel>; close: () => Promise<void>; contextUsage?: () => ContextOccupancy | undefined; quickReplies: () => QuickRepliesCapture | undefined }

const noClose = async (): Promise<void> => {}

export function resolveModel(agent: LoadedAgent, override?: ModelOverride, tools?: ToolSet, mcpServers?: RunMcpServer[], { system, screenshots, sessionId, readOnly, effort, onClaudeCompaction }: ResolveModelOptions = {}): ResolvedModel {
    const { provider, model } = pairFor(agent, override)
    // `wrapLanguageModel` runs the list from the end: the guard sits nearest the model, so no other
    // middleware ever reads a fake tool call, the card tags go next, and the quick replies read the
    // text right after them.
    const replies = createQuickRepliesCapture()
    const cardTags = createCardTagGuard(agent.id, provider)
    const guard = createFakeToolCallGuard(agent.id)
    if (provider === 'codex') {
        const codex = codexAppServerProvider(agent, tools, mcpServers, { system, readOnly })
        const context = codexContextCapture(model)
        return { model: wrapLanguageModel({ model: codex(model), middleware: [codexMcpCompatibilityMiddleware, createCodexImageMiddleware(agent.id), replies.middleware, cardTags, guard, context.middleware] }), close: () => codex.close(), contextUsage: context.read, quickReplies: replies.read }
    }
    if (provider === 'claude') {
        const capture = claudeContextCapture(agent.resolved.connection?.id, onClaudeCompaction)
        // `ultra` is Codex's alone: `runEffort` never hands it to a Claude model.
        const claudeEffort = effort === 'ultra' ? null : effort
        const claude = claudeProvider(agent, tools, mcpServers, capture, { system, screenshots, claudeTools: [CLAUDE_TOOL_SEARCH, ...(agent.config.tools.web ? CLAUDE_RUN_TOOLS : [])], historyAsBlocks: true }).languageModel(model, claudeEffort ? { effort: claudeEffort } : undefined)
        return { model: wrapLanguageModel({ model: claude, middleware: [claudeScreenshotMiddleware, replies.middleware, cardTags, guard] }), close: noClose, contextUsage: capture.read, quickReplies: replies.read }
    }
    // OpenCode runs in Rerun's own loop, on the SDK of whichever format the model is served on.
    if (provider === 'opencode') {
        const opencode = opencodeLanguageModel(agent.resolved.connection, model, sessionId ?? oneShotSessionId(agent))
        return { model: wrapLanguageModel({ model: opencode.model, middleware: [...opencode.middleware, opencodeUsageMiddleware, replies.middleware, cardTags, guard] }), close: noClose, quickReplies: replies.read }
    }
    // Asking for the reasoning and reading it back are both off the OpenAI chat format, so they are
    // wired here rather than in the registry: the one-shot calls that go through `modelFor`
    // (compaction, curator, vision, memory reconcile) have no one to show a thought to.
    if (provider === 'rerun' || provider === 'openrouter') {
        const withReasoning = reasoningFetchFor(provider === 'openrouter' ? (effort ?? null) : null)
        const openrouter = openaiChat({ ...openrouterCompatibleOptions(agent, provider), fetch: provider === 'openrouter' ? cacheBreakpointsFetch(withReasoning, agent.promptCacheTtl) : withReasoning })
        return { model: wrapLanguageModel({ model: openrouter.languageModel(model), middleware: [openrouterStreamRetryMiddleware, openrouterReasoningMiddleware, replies.middleware, cardTags, guard] }), close: noClose, quickReplies: replies.read }
    }
    if (provider === 'custom') {
        const custom = customLanguageModel(agent, model)
        return { model: wrapLanguageModel({ model: custom.model, middleware: [...custom.middleware, replies.middleware, cardTags, guard] }), close: noClose, quickReplies: replies.read }
    }
    // Grok runs in Rerun's own loop too, on the Responses API of its subscription's proxy.
    if (provider === 'grok') {
        const grok = grokLanguageModel(agent.resolved.connection, model, sessionId ?? oneShotSessionId(agent))
        return { model: wrapLanguageModel({ model: grok.model, middleware: [...grok.middleware, replies.middleware, cardTags, guard] }), close: noClose, quickReplies: replies.read }
    }
    const middleware = provider === 'google' ? [googleToolSchemaMiddleware, replies.middleware, cardTags, guard] : [replies.middleware, cardTags, guard]
    return { model: wrapLanguageModel({ model: registryFor(agent, provider, tools, mcpServers).languageModel(`${provider}:${model}`), middleware }), close: noClose, quickReplies: replies.read }
}

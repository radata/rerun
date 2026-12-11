import { switchedOffFamilies } from '../../../tools/catalog.js'
import type { PromptContext, PromptSection } from '../context.js'
import { section } from '../section.js'

// Without it, a coworker that misses a tool takes the switch a person turned off for an outage, and
// reports a bug instead of saying where to turn it back on. The families only: their tools would cost
// every run, and tool_call names the family of the one it is asked for.
function capabilitiesOffNote(config: PromptContext['agent']['config']): string {
    const off = switchedOffFamilies(config).map(({ name }) => name)
    if (off.length === 0) return ''
    return `A person switched these capabilities off for you in your Capabilities settings, so their tools are not in this run: ${off.join(', ')}. When a task needs one of them, say in one line that it is switched off and that they can switch it back on in your Capabilities, then do what you can without it. Never report it as an outage or a bug, and never run another tool in its place.`
}

export const capabilitiesOffSection: PromptSection = ({ agent }) => section('capabilities_off', capabilitiesOffNote(agent.config))

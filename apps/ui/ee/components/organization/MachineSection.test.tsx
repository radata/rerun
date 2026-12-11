// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { buttons, mountsConsoleView, render, text } from './console-view.harness'
import { MachineSection, type MachinePerformance } from './MachineSection'
import type { MachineResize } from './MachineSize'

mountsConsoleView()

const reading = { size: 'medium', diskGib: 60, usedDiskGib: 41, usage: { usedMemoryGib: 9, memoryGib: 16, cpuShare: 0.4, vcpus: 4 } } as const
const quietDay = Array<number>(24).fill(0)
const performance = (hours: number[] | null = quietDay, failedTasks = 0): MachinePerformance => ({ reading: hours ? reading : null, hours, failedTasks })
const resize = (overrides: Partial<MachineResize> = {}): MachineResize => ({ current: 'medium', machine: reading, storagePacks: 0, giftedStorageGib: 0, resizing: false, onResize: vi.fn(async () => ({ ok: true as const })), ...overrides })
const section = ({ size = resize(), day = performance(), reason }: { size?: MachineResize; day?: MachinePerformance; reason?: string } = {}) => render(<MachineSection workspaceName="Acme" resize={size} performance={day} reason={reason} />)

const click = (element: HTMLElement) => act(async () => element.click())
// The last one: a dialog is portaled after the page.
const lastButton = (name: string) => buttons().findLast(candidate => candidate.textContent?.trim() === name)!
const card = (size: string) => {
    const found = buttons().find(candidate => candidate.hasAttribute('aria-pressed') && candidate.textContent?.startsWith(size))
    if (!found) throw new Error(`no card ${size}`)
    return found
}

// A disabled control sits in a focusable wrapper whose tooltip says why.
async function reasonOf(control: HTMLElement): Promise<string> {
    const wrapper = control.closest<HTMLElement>('span[tabindex="0"]')
    if (!wrapper) throw new Error('no reason around this control')
    await act(async () => wrapper.focus())
    const reason = document.querySelector('[role="tooltip"]')?.textContent ?? ''
    await act(async () => wrapper.blur())
    return reason
}

describe('the machine of a client workspace', () => {
    it('moves to a larger size, saying what it costs the organization and the machine', async () => {
        const onResize = vi.fn(async () => ({ ok: true as const }))
        await section({ size: resize({ onResize }) })
        expect(text()).toContain('No overload in the last 24 hours')
        await click(lastButton('Change size'))
        expect(lastButton('Machine size').disabled).toBe(true)
        await click(card('Large'))
        for (const line of ['$50 more a month, from today', 'Restarts once, in under a minute', 'Files, coworkers and chats stay.']) expect(text()).toContain(line)
        await click(lastButton('Move to Large'))
        expect(onResize).toHaveBeenCalledExactlyOnceWith('large')
    })

    it('says a smaller size costs less from the next bill, and moves the machine', async () => {
        await section({ size: resize({ machine: { ...reading, usedDiskGib: 9 } }) })
        await click(lastButton('Change size'))
        await click(card('Small'))
        for (const line of ['$20 less a month, from the next bill', 'Moves to a fresh machine, a few minutes offline']) expect(text()).toContain(line)
    })

    it('greys out a size too small for what the machine holds', async () => {
        await section()
        await click(lastButton('Change size'))
        expect(card('Small').disabled).toBe(true)
        expect(await reasonOf(card('Small'))).toBe('It holds 41 GB, too much for 20 GB.')
        expect(card('Large').disabled).toBe(false)
    })

    it('tells how long it was overloaded and the tasks that failed', async () => {
        await section({ day: performance([...quietDay.slice(1), 30], 2) })
        expect(text()).toMatch(/Overloaded .+ in the last 24 hours · 2 tasks failed/)
    })

    it('waits for the machine to run before it tells anything', async () => {
        await section({ day: performance(null) })
        expect(text()).toContain('Figures show once the machine runs')
    })

    it('never greys out the size it runs on, however full its disk', async () => {
        await section({ size: resize({ current: 'small', machine: { size: 'small', diskGib: 20, usedDiskGib: 16 } }) })
        await click(lastButton('Change size'))
        expect(card('Small').disabled).toBe(false)
        expect(card('Medium').disabled).toBe(false)
    })

    it('counts the storage it was given in the disk of a smaller size', async () => {
        await section({ size: resize({ giftedStorageGib: 40 }) })
        await click(lastButton('Change size'))
        expect(card('Small').disabled).toBe(false)
    })

    it('locks the sizes while it is being resized', async () => {
        await section({ size: resize({ resizing: true }) })
        expect(text()).toContain('Being resized, ready in a few minutes')
        await click(lastButton('Change size'))
        expect(card('Large').disabled).toBe(true)
        expect(await reasonOf(card('Large'))).toBe('Being resized, ready in a few minutes')
    })

    it('says why the size cannot be changed', async () => {
        await section({ reason: 'Only an owner can do this' })
        expect(lastButton('Change size').disabled).toBe(true)
        expect(await reasonOf(lastButton('Change size'))).toBe('Only an owner can do this')
    })
})

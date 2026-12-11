'use client'

import { motion } from 'motion/react'
import { BorderBeam } from '@rerun/ui'
import type { CSSProperties, ReactNode } from 'react'

import { SpendCount } from '@/components/chat/spend/SpendCount'
import { beamAngle } from '@rerun/contracts'
import { cn } from '@/lib/utils'

// Sizes are in container width units: the same slide reads the same on a phone, in the desktop
// frame and on the 1080 px share card.
export function SlideBody({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn('relative flex h-full flex-col px-[8cqw] pt-[18cqw] pb-[10cqw] text-(--rw-ink)', className)}>{children}</div>
}

// The beam takes the chapter's accent. Only the chip that opens a slide wears it, and it stays still.
const ACCENT_BEAM = { '--beam-1': 'color-mix(in srgb, var(--rw-accent) 55%, transparent)', '--beam-2': 'color-mix(in srgb, var(--rw-accent) 6%, transparent)' } as CSSProperties

// Small text never stands on the shader alone: it sits on a flat of the night, so it keeps its
// contrast whatever passes behind it.
export function Chip({ children, beam = false, className }: { children: ReactNode; beam?: boolean; className?: string }) {
    const angle = beamAngle(typeof children === 'string' ? children : String(beam))
    return (
        <span className={cn('relative inline-flex w-fit rounded-full bg-(--rw-plate)/60 text-(--rw-ink)', !beam && 'ring-1 ring-(--rw-ink)/10', className)}>
            {beam && <BorderBeam pattern="arcs" tone="white" angle={angle} style={ACCENT_BEAM} />}
            {children}
        </span>
    )
}

export function Kicker({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
    return (
        <Rise delay={delay} className="w-fit">
            <Chip beam className="px-[3cqw] py-[1.4cqw] text-[3.2cqw] font-medium tracking-[0.2em] uppercase">{children}</Chip>
        </Rise>
    )
}

export function Note({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
    return (
        <Rise delay={delay} className="w-fit">
            <Chip className="px-[3.4cqw] py-[1.6cqw] text-[3.8cqw]">{children}</Chip>
        </Rise>
    )
}

export function Rise({ children, delay = 0, className }: { children: ReactNode; delay?: number; className?: string }) {
    return (
        <motion.div
            className={className}
            initial={{ opacity: 0, y: 24, filter: 'blur(6px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            transition={{ duration: 0.7, delay, ease: [0.16, 1, 0.3, 1] }}
        >
            {children}
        </motion.div>
    )
}

export function BigCount({ value, className }: { value: number; className?: string }) {
    return <SpendCount value={value} className={cn('block text-[24cqw] leading-[0.9] font-semibold tracking-tight', className)} />
}

export function Plate({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn('rounded-[3cqw] bg-(--rw-plate)/55 px-[4cqw] py-[3cqw] ring-1 ring-(--rw-ink)/10', className)}>{children}</div>
}

import type { RewindSlideId } from './slide-ids'

// One song for the whole story: a four-bar loop in A minor (Am7, Fmaj7, Cmaj7, G6) that never
// changes key nor tempo. The chapters only bring instruments in and out and open the filter, the
// way a track builds and breathes.
const BARS = [
    { chord: [57, 60, 64, 67], bass: 45 },
    { chord: [53, 57, 60, 64], bass: 41 },
    { chord: [52, 55, 59, 60], bass: 36 },
    { chord: [55, 59, 62, 64], bass: 43 },
]

// The hook, bar by bar: step in the bar (sixteenths) and MIDI note.
const HOOK: [number, number][][] = [
    [
        [0, 76],
        [3, 74],
        [6, 72],
        [10, 69],
        [12, 72],
    ],
    [
        [0, 72],
        [3, 69],
        [6, 67],
        [10, 69],
        [14, 72],
    ],
    [
        [0, 76],
        [3, 79],
        [6, 76],
        [10, 74],
        [12, 72],
    ],
    [
        [0, 74],
        [4, 71],
        [8, 74],
        [12, 67],
    ],
]

type Style = {
    bpm: number
    // Share of a sixteenth the off-beats are pushed back by.
    swing: number
    keys: number[]
    keysDecay: number
    bass: number[]
    kick: number[]
    snare: number[]
    hats: number[]
}

const LOFI: Style = { bpm: 84, swing: 0.3, keys: [0, 6, 10], keysDecay: 1.8, bass: [0, 10], kick: [0, 7, 10], snare: [4, 12], hats: [0, 2, 4, 6, 8, 10, 12, 14] }
const BASS_LENGTH_S = 0.5

// From which energy of a chapter each part plays: the night and the memory keep only the keys.
const LAYERS = { keys: 0, bass: 0.3, hats: 0.4, drums: 0.5, hook: 0.65 } as const
type Layer = keyof typeof LAYERS

const LOOKAHEAD_S = 0.12
const TICK_MS = 25
const STEPS_PER_BAR = 16
const LAYER_GLIDE_S = 0.6
const FILTER_GLIDE_S = 1.2
const FADE_S = 2

const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12)
const cutoffFor = (energy: number) => 700 + energy * energy * 11000

export class RewindSoundtrack {
    private context: AudioContext | null = null
    private output: GainNode | null = null
    private filter: BiquadFilterNode | null = null
    private reverb: GainNode | null = null
    private layers: Record<Layer, GainNode> | null = null
    private noise: AudioBuffer | null = null
    private timer: ReturnType<typeof setInterval> | null = null
    private step = 0
    private nextAt = 0

    start(_chapter: RewindSlideId, energy: number) {
        if (this.context) return
        const context = new AudioContext()
        const output = context.createGain()
        output.gain.value = 0
        output.connect(context.destination)

        const filter = context.createBiquadFilter()
        filter.type = 'lowpass'
        filter.Q.value = 0.7
        filter.frequency.value = cutoffFor(energy)
        filter.connect(output)

        const reverb = context.createGain()
        reverb.gain.value = 0.22
        const convolver = context.createConvolver()
        convolver.buffer = this.impulse(context, 2.4)
        reverb.connect(convolver)
        convolver.connect(filter)

        const layers = Object.fromEntries(
            (Object.keys(LAYERS) as Layer[]).map(layer => {
                const gain = context.createGain()
                gain.gain.value = energy >= LAYERS[layer] ? 1 : 0
                gain.connect(filter)
                return [layer, gain]
            }),
        ) as Record<Layer, GainNode>

        const noise = context.createBuffer(1, context.sampleRate, context.sampleRate)
        const data = noise.getChannelData(0)
        for (let index = 0; index < data.length; index += 1) data[index] = Math.random() * 2 - 1

        output.gain.linearRampToValueAtTime(0.9, context.currentTime + FADE_S)
        Object.assign(this, { context, output, filter, reverb, layers, noise })
        this.nextAt = context.currentTime + 0.08
        this.timer = setInterval(() => this.schedule(), TICK_MS)
    }

    stop() {
        const { context, output } = this
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        this.context = null
        if (!context || !output) return
        output.gain.cancelScheduledValues(context.currentTime)
        output.gain.setValueAtTime(output.gain.value, context.currentTime)
        output.gain.linearRampToValueAtTime(0, context.currentTime + 0.6)
        setTimeout(() => void context.close(), 700)
    }

    setChapter(_chapter: RewindSlideId, energy: number) {
        const { context, filter, layers } = this
        if (!context || !filter || !layers) return
        const now = context.currentTime
        filter.frequency.setTargetAtTime(cutoffFor(energy), now, FILTER_GLIDE_S / 3)
        for (const layer of Object.keys(LAYERS) as Layer[]) layers[layer].gain.setTargetAtTime(energy >= LAYERS[layer] ? 1 : 0, now, LAYER_GLIDE_S / 3)
    }

    private schedule() {
        const context = this.context
        if (!context) return
        const style = LOFI
        const sixteenth = 60 / style.bpm / 4
        while (this.nextAt < context.currentTime + LOOKAHEAD_S) {
            const inBar = this.step % STEPS_PER_BAR
            const at = this.nextAt + (inBar % 2 === 1 ? style.swing * sixteenth : 0)
            this.play(style, this.step, inBar, at)
            this.nextAt += sixteenth
            this.step += 1
        }
    }

    private play(style: Style, step: number, inBar: number, at: number) {
        const { layers } = this
        if (!layers) return
        const bar = BARS[Math.floor(step / STEPS_PER_BAR) % BARS.length]
        const hook = HOOK[Math.floor(step / STEPS_PER_BAR) % HOOK.length]

        if (style.keys.includes(inBar)) {
            const soft = inBar === 0 ? 1 : 0.7
            bar.chord.forEach((midi, index) => this.electricPiano(frequency(midi), at + index * 0.008, style.keysDecay, 0.07 * soft, layers.keys))
        }
        if (style.bass.includes(inBar)) this.bass(frequency(bar.bass), at, BASS_LENGTH_S, layers.bass)
        for (const [hookStep, midi] of hook) if (hookStep === inBar) this.lead(frequency(midi), at, layers.hook)
        if (style.kick.includes(inBar)) this.kick(at, layers.drums)
        if (style.snare.includes(inBar)) this.snare(at, layers.drums)
        if (style.hats.includes(inBar)) this.hat(at, inBar % 4 === 2 ? 0.05 : 0.03, layers.hats)
    }

    // A Rhodes-like tine: a sine carrier moved by a sine modulator whose depth falls fast.
    private electricPiano(hz: number, at: number, decay: number, level: number, destination: GainNode) {
        const { context, reverb } = this
        if (!context || !reverb) return
        const carrier = context.createOscillator()
        const modulator = context.createOscillator()
        const depth = context.createGain()
        const amp = context.createGain()
        carrier.frequency.value = hz
        modulator.frequency.value = hz
        depth.gain.setValueAtTime(hz * 1.6, at)
        depth.gain.exponentialRampToValueAtTime(hz * 0.15, at + 0.35)
        amp.gain.setValueAtTime(0.0001, at)
        amp.gain.exponentialRampToValueAtTime(level, at + 0.006)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + decay)
        modulator.connect(depth)
        depth.connect(carrier.frequency)
        carrier.connect(amp)
        amp.connect(destination)
        amp.connect(reverb)
        for (const oscillator of [carrier, modulator]) {
            oscillator.start(at)
            oscillator.stop(at + decay + 0.05)
        }
    }

    private bass(hz: number, at: number, length: number, destination: GainNode) {
        const context = this.context
        if (!context) return
        const voice = context.createOscillator()
        const body = context.createOscillator()
        const amp = context.createGain()
        voice.type = 'sine'
        body.type = 'triangle'
        voice.frequency.value = hz
        body.frequency.value = hz
        amp.gain.setValueAtTime(0.0001, at)
        amp.gain.exponentialRampToValueAtTime(0.22, at + 0.01)
        amp.gain.setValueAtTime(0.22, at + length * 0.6)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + length)
        const bodyLevel = context.createGain()
        bodyLevel.gain.value = 0.25
        voice.connect(amp)
        body.connect(bodyLevel)
        bodyLevel.connect(amp)
        amp.connect(destination)
        for (const oscillator of [voice, body]) {
            oscillator.start(at)
            oscillator.stop(at + length + 0.05)
        }
    }

    // A mellow pluck with a slow vibrato: the hook, never a bell.
    private lead(hz: number, at: number, destination: GainNode) {
        const { context, reverb } = this
        if (!context || !reverb) return
        const voice = context.createOscillator()
        const vibrato = context.createOscillator()
        const vibratoDepth = context.createGain()
        const tone = context.createBiquadFilter()
        const amp = context.createGain()
        voice.type = 'triangle'
        voice.frequency.value = hz
        vibrato.frequency.value = 5
        vibratoDepth.gain.value = hz * 0.004
        tone.type = 'lowpass'
        tone.frequency.value = 2400
        amp.gain.setValueAtTime(0.0001, at)
        amp.gain.exponentialRampToValueAtTime(0.06, at + 0.012)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.7)
        vibrato.connect(vibratoDepth)
        vibratoDepth.connect(voice.frequency)
        voice.connect(tone)
        tone.connect(amp)
        amp.connect(destination)
        amp.connect(reverb)
        for (const oscillator of [voice, vibrato]) {
            oscillator.start(at)
            oscillator.stop(at + 0.75)
        }
    }

    private kick(at: number, destination: GainNode) {
        const context = this.context
        if (!context) return
        const voice = context.createOscillator()
        const amp = context.createGain()
        voice.frequency.setValueAtTime(150, at)
        voice.frequency.exponentialRampToValueAtTime(45, at + 0.12)
        amp.gain.setValueAtTime(0.5, at)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.4)
        voice.connect(amp)
        amp.connect(destination)
        voice.start(at)
        voice.stop(at + 0.42)
    }

    private snare(at: number, destination: GainNode) {
        const { context, noise, reverb } = this
        if (!context || !noise || !reverb) return
        const source = context.createBufferSource()
        source.buffer = noise
        const band = context.createBiquadFilter()
        band.type = 'bandpass'
        band.frequency.value = 1900
        band.Q.value = 0.8
        const amp = context.createGain()
        amp.gain.setValueAtTime(0.18, at)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.2)
        source.connect(band)
        band.connect(amp)
        amp.connect(destination)
        amp.connect(reverb)
        source.start(at, Math.random() * 0.5, 0.22)
    }

    private hat(at: number, level: number, destination: GainNode) {
        const { context, noise } = this
        if (!context || !noise) return
        const source = context.createBufferSource()
        source.buffer = noise
        const high = context.createBiquadFilter()
        high.type = 'highpass'
        high.frequency.value = 8000
        const amp = context.createGain()
        amp.gain.setValueAtTime(level, at)
        amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.05)
        source.connect(high)
        high.connect(amp)
        amp.connect(destination)
        source.start(at, Math.random() * 0.5, 0.06)
    }

    // A room made of decaying noise: enough air for the keys without a sample to ship.
    private impulse(context: AudioContext, seconds: number): AudioBuffer {
        const length = Math.floor(context.sampleRate * seconds)
        const buffer = context.createBuffer(2, length, context.sampleRate)
        for (let channel = 0; channel < 2; channel += 1) {
            const data = buffer.getChannelData(channel)
            for (let index = 0; index < length; index += 1) data[index] = (Math.random() * 2 - 1) * (1 - index / length) ** 3
        }
        return buffer
    }
}

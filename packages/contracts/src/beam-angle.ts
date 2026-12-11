// The angle a BorderBeam starts from, drawn from a seed (an id, a name): every beam catches the light
// somewhere else, and the same seed lands on the same angle on the server and the client, so hydration
// holds and a beam never jumps between renders. The factor 31 is coprime with 360: two consecutive ids
// of React land about thirty degrees apart.
export function beamAngle(seed: string): number {
    let hash = 0
    for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0
    return Math.abs(hash) % 360
}

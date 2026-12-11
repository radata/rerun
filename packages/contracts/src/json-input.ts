// A tool input the model wrote as a JSON string instead of an array or an object.
export function coerceJsonArray(value: unknown): unknown {
    if (typeof value !== 'string') return value
    try {
        return JSON.parse(value)
    } catch {
        return value
    }
}

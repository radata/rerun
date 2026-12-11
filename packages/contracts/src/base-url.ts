export function trimBaseUrl(baseUrl: string): string {
    return baseUrl.trim().replace(/\/+$/, '')
}

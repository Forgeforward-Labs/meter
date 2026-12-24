/** Kept apart from the console store so the landing page can read stats without loading the SDK. */
export const GATEWAY_URL: string = import.meta.env.VITE_METER_URL ?? 'http://localhost:8787'

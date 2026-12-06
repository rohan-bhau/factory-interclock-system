const apiBaseUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;

if (!apiBaseUrl || apiBaseUrl.trim().length === 0) {
  throw new Error('Missing required environment variable: VITE_API_BASE_URL');
}

export const clientEnv = {
  apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''),
} as const;

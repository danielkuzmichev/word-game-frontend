export interface GameInfo {
  id: string
  gameType: string
  maxPlayers: number
  durationSeconds: number
  language?: string
  currentPlayers: number
  freeSlots: number
  players?: Array<{ playerToken: string; nickname: string }>
}

export interface PreparedSession {
  gameId: string
  sessionId: string
  maxPlayers: number
  durationSeconds: number
}

const apiBase = (import.meta.env.VITE_MATCHMAKING_URL ?? '').replace(/\/$/, '')
export const websocketUrl = import.meta.env.VITE_WEBSOCKET_URL ?? 'ws://localhost:8081'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
      ...options?.headers,
    },
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(data?.detail ?? data?.error ?? `Ошибка сервера: ${response.status}`)
  }
  return data as T
}

export const gameApi = {
  list: (gameType?: string) => request<{ games: GameInfo[] }>(`/api/games${gameType ? `?gameType=${encodeURIComponent(gameType)}` : ''}`),
  create: async (gameType: string, maxPlayers: number, durationSeconds?: number, language = 'ru') => {
    const created = await request<Omit<GameInfo, 'id'> & { gameId: string }>('/api/games', {
      method: 'POST',
      body: JSON.stringify({
        gameType,
        maxPlayers,
        language,
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
      }),
    })
    const { gameId, ...details } = created
    return { ...details, id: gameId }
  },
  addPlayer: (id: string, playerToken: string, nickname: string) =>
    request<GameInfo>(`/api/games/${encodeURIComponent(id)}/players`, {
      method: 'POST',
      body: JSON.stringify({ playerToken, nickname }),
    }),
  removePlayer: (id: string, playerToken: string) =>
    request<GameInfo>(`/api/games/${encodeURIComponent(id)}/players`, {
      method: 'DELETE',
      body: JSON.stringify({ playerToken }),
    }),
  prepareSession: (id: string) =>
    request<PreparedSession>(`/api/games/${encodeURIComponent(id)}/session`, { method: 'POST' }),
  findSession: (id: string) =>
    request<PreparedSession>(`/api/games/${encodeURIComponent(id)}/session`),
  get: (id: string) => request<GameInfo>(`/api/games/${encodeURIComponent(id)}`),
}

export function createPlayerToken(): string {
  return crypto.randomUUID()
}

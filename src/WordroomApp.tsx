import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Check, Clock3, Crown, DoorOpen, Gamepad2, Languages, LoaderCircle, Search, Settings2, Sparkles, Users, X } from 'lucide-react'
import { createPlayerToken, gameApi, websocketUrl, type GameInfo, type PreparedSession } from './api'
import './Wordroom.css'

type Screen = 'menu' | 'create' | 'browse' | 'lobby' | 'game' | 'results'
type Identity = { nickname: string; token: string }
type AssembledLetter = { id: number; value: string; sourceIndex?: number }
type PlayerResult = { playerToken: string; nickname: string; score: number; place: number; is_winner: boolean }

type SocketCommand =
  | { kind: 'create'; sessionId: string; gameId: string; maxPlayers: number }
  | { kind: 'join'; sessionId: string; gameId: string }

const modes = [
  { value: 'total_score', label: 'Сумма слов', mark: 'Σ', detail: 'Очко за каждое слово' },
  { value: 'unique_words_by_length', label: 'Уникальность', mark: '✳', detail: 'Слова без дублей' },
]

const languages = [
  { value: 'ru', label: 'Русский' },
  // { value: 'en', label: 'Английский' },
  // { value: 'tr', label: 'Турецкий' },
]

const MAX_PLAYERS = 8

function loadIdentity(): Identity {
  try {
    const value = localStorage.getItem('wordroom-player')
    if (value) return JSON.parse(value) as Identity
  } catch {
    localStorage.removeItem('wordroom-player')
  }
  return { nickname: '', token: createPlayerToken() }
}

export default function WordroomApp() {
  const [screen, setScreen] = useState<Screen>('menu')
  const [identity, setIdentity] = useState<Identity>(loadIdentity)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState(modes[0].value)
  const [language, setLanguage] = useState(languages[0].value)
  const [duration, setDuration] = useState<number | ''>(60)
  const [maxPlayers, setMaxPlayers] = useState(2)
  const [games, setGames] = useState<GameInfo[]>([])
  const [filter, setFilter] = useState('')
  const [gameSearchId, setGameSearchId] = useState('')
  const [game, setGame] = useState<GameInfo | null>(null)
  const [session, setSession] = useState<PreparedSession | null>(null)
  const [socketStatus, setSocketStatus] = useState<'idle' | 'connecting' | 'connected' | 'offline'>('idle')
  const [socketCommand, setSocketCommand] = useState<SocketCommand | null>(null)
  const [knownPlayers, setKnownPlayers] = useState<Record<string, string>>({})
  const [countdown, setCountdown] = useState<number | null>(null)
  const [canCancelStart, setCanCancelStart] = useState(false)
  const [targetWord, setTargetWord] = useState('')
  const [assembledLetters, setAssembledLetters] = useState<AssembledLetter[]>([])
  const [typingValue, setTypingValue] = useState('')
  const [foundWords, setFoundWords] = useState<string[]>([])
  const [guessNotice, setGuessNotice] = useState('')
  const [guessStatus, setGuessStatus] = useState<'idle' | 'pending' | 'valid' | 'invalid'>('idle')
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [playerSummary, setPlayerSummary] = useState<{ score: number; place: number; is_winner: boolean } | null>(null)
  const [playerResults, setPlayerResults] = useState<PlayerResult[]>([])
  const deadline = useRef<number | null>(null)
  const socket = useRef<WebSocket | null>(null)
  const kickedByAdmin = useRef(false)
  const typingInput = useRef<HTMLInputElement | null>(null)
  const isComposing = useRef(false)
  const nextLetterId = useRef(0)
  const targetLetters = [...targetWord]
  const guess = assembledLetters.map(({ value }) => value).join('')

  useEffect(() => {
    localStorage.setItem('wordroom-player', JSON.stringify(identity))
  }, [identity])

  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(''), 5000)
    return () => window.clearTimeout(timeout)
  }, [notice])

  useEffect(() => {
    if (!socketCommand) return

    kickedByAdmin.current = false
    socket.current?.close()
    const connection = new WebSocket(websocketUrl)
    socket.current = connection
    setSocketStatus('connecting')

    connection.onopen = () => {
      setSocketStatus('connected')
      const payload = socketCommand.kind === 'create'
        ? {
            processId: socketCommand.gameId,
            countOfConnections: socketCommand.maxPlayers,
            playerToken: identity.token,
            sessionId: socketCommand.sessionId,
          }
        : {
            sessionId: socketCommand.sessionId,
            playerToken: identity.token,
          }

      connection.send(JSON.stringify({
        type: socketCommand.kind === 'create' ? 'create_session' : 'join_session',
        payload,
      }))
    }

    connection.onmessage = ({ data }) => {
      try {
        const packet = JSON.parse(String(data)) as { type?: string; payload?: Record<string, unknown> }
        const payload = packet.payload ?? {}

        switch (packet.type) {
          case 'session_created':
            setNotice('Комната готова. Поделитесь кодом.')
            break
          case 'session_joined':
            setNotice('Вы подключились к комнате.')
            break
          case 'countdown':
            setCountdown(Number(payload.remainingSeconds ?? 5))
            setCanCancelStart(payload.canCancel === true)
            break
          case 'countdown_cancelled':
            setCountdown(null)
            setCanCancelStart(false)
            setNotice('Запуск отменён. Можно продолжить ждать игроков.')
            break
          case 'match_started':
            setCountdown(null)
            setCanCancelStart(false)
            if (typeof payload.target_word === 'string') setTargetWord(payload.target_word)
            const totalTime = typeof payload.duration === 'number' ? payload.duration : game?.durationSeconds
            if (totalTime === undefined) {
              setNotice('Сервер не передал длительность матча.')
              break
            }
            deadline.current = Date.now() + totalTime * 1000
            setSecondsLeft(totalTime)
            setScreen('game')
            break
          case 'word_result':
            {
              const message = String(payload.message ?? '')
              const notice = ({
              found_word: 'Слово найдено!',
              not_found_word: 'Такого слова нет в словаре.',
              repeated_word: 'Это слово уже было найдено.',
              } as Record<string, string>)[message]
                ?? (message === 'The letter is missing from the target word' ? 'В слове есть лишняя буква.' : message || 'Слово обработано')
              const submittedWord = typeof payload.word === 'string' ? payload.word : ''

              setGuessNotice(notice)
              setGuessStatus(message === 'found_word' ? 'valid' : 'invalid')
              if (message === 'found_word' && submittedWord) {
                setFoundWords((items) => items.includes(submittedWord) ? items : [submittedWord, ...items])
              }
              setAssembledLetters([])
              setTypingValue('')
            }
            break
          case 'error':
            setNotice(String(payload.message ?? 'Ошибка соединения'))
            break
          case 'admin_left':
            kickedByAdmin.current = true
            setNotice('Админ покинул игру')
            setSocketCommand(null)
            setGame(null)
            setSession(null)
            resetRoundState()
            setScreen('menu')
            break
          case 'summarize_results': {
            const summary = payload.summary as Record<string, unknown> | undefined
            const normalizedSummary = summary && typeof summary === 'object'
              ? {
                  score: Number(summary.score ?? 0),
                  place: Number(summary.place ?? 1),
                  is_winner: Boolean(summary.is_winner),
                }
              : null

            setPlayerSummary(normalizedSummary)
            const leaderboard = Array.isArray(payload.leaderboard)
              ? payload.leaderboard.flatMap((entry) => {
                  if (!entry || typeof entry !== 'object') return []
                  const result = entry as Record<string, unknown>
                  if (typeof result.playerToken !== 'string') return []
                  return [{
                    playerToken: result.playerToken,
                    nickname: typeof result.nickname === 'string' ? result.nickname : '',
                    score: Number(result.score ?? 0),
                    place: Number(result.place ?? 0),
                    is_winner: Boolean(result.is_winner),
                  }]
                })
              : []
            setPlayerResults(leaderboard.sort((left, right) => left.place - right.place))
            setScreen('results')
            break
          }
          default:
            break
        }
      } catch {
        // ignore non-json packets
      }
    }

    connection.onerror = () => {
      setSocketStatus('offline')
      if (!kickedByAdmin.current) {
        setNotice('Не удалось подключиться к игровому серверу.')
      }
    }
    connection.onclose = () => setSocketStatus('offline')

    return () => {
      connection.close()
      if (socket.current === connection) socket.current = null
    }
  }, [socketCommand, game?.durationSeconds, duration, identity.token])

  useEffect(() => {
    if (screen !== 'game') return
    const interval = window.setInterval(() => {
      if (deadline.current === null) return
      const remaining = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))
      setSecondsLeft(remaining)
      if (remaining === 0) deadline.current = null
    }, 200)
    return () => window.clearInterval(interval)
  }, [screen])

  useEffect(() => {
    if (screen !== 'lobby' || !game) return

    let active = true
    const gameId = game.id
    const refreshLobbyGame = async () => {
      try {
        const latestGame = await gameApi.get(gameId)
        if (active) {
          setGame((current) => current?.id === gameId ? { ...current, ...latestGame } : current)
        }
      } catch {
        // Keep the lobby usable if a refresh fails temporarily.
      }
    }

    void refreshLobbyGame()
    const interval = window.setInterval(() => void refreshLobbyGame(), 1500)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [screen, game?.id])

  useEffect(() => {
    if (countdown === null || countdown <= 0) return
    const timeout = window.setTimeout(() => setCountdown((value) => (value === null ? null : value - 1)), 1000)
    return () => window.clearTimeout(timeout)
  }, [countdown])

  async function createGame() {
    if (!identity.nickname.trim()) {
      setNotice('Введите имя игрока перед созданием комнаты.')
      return
    }
    const playerLimit = Math.min(MAX_PLAYERS, Math.max(1, maxPlayers))
    setMaxPlayers(playerLimit)
    setBusy(true)
    try {
      const created = await gameApi.create(mode, playerLimit, duration === '' ? undefined : duration, language)
      const joined = await gameApi.addPlayer(created.id, identity.token, identity.nickname.trim())
      const prepared = await gameApi.prepareSession(created.id)
      resetRoundState()
      setGame({ ...created, ...joined })
      setSession(prepared)
      setKnownPlayers({ [identity.token]: identity.nickname.trim() })
      setSocketCommand({ kind: 'create', sessionId: prepared.sessionId, gameId: created.id, maxPlayers: playerLimit })
      setScreen('lobby')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось создать игру.')
    } finally {
      setBusy(false)
    }
  }

  async function refreshGames() {
    setBusy(true)
    try {
      const response = await gameApi.list(filter || undefined)
      setGames(response.games)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось загрузить список.')
    } finally {
      setBusy(false)
    }
  }

  async function joinGame(item: GameInfo) {
    if (!identity.nickname.trim()) {
      setNotice('Введите имя игрока, чтобы войти в комнату.')
      return
    }
    setBusy(true)
    try {
      const joined = await gameApi.addPlayer(item.id, identity.token, identity.nickname.trim())

      let prepared: PreparedSession | null = null
      for (let attempt = 0; attempt < 15; attempt++) {
        try {
          prepared = await gameApi.findSession(item.id)
          break
        } catch {
          await new Promise((resolve) => window.setTimeout(resolve, 400))
        }
      }

      if (!prepared) {
        throw new Error('Комната ещё не создана. Попробуйте присоединиться снова.')
      }

      resetRoundState()
      setGame({ ...item, ...joined })
      setSession(prepared)
      setKnownPlayers((current) => ({ ...current, [identity.token]: identity.nickname.trim() }))
      setSocketCommand({ kind: 'join', sessionId: prepared.sessionId, gameId: item.id })
      setScreen('lobby')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Не удалось присоединиться.')
    } finally {
      setBusy(false)
    }
  }

  async function searchGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = gameSearchId.trim()
    if (!id) return

    setBusy(true)
    try {
      const found = await gameApi.get(id)
      setGames([found])
      setNotice('Игра найдена.')
    } catch (error) {
      setGames([])
      setNotice(error instanceof Error ? error.message : 'Игра не найдена.')
    } finally {
      setBusy(false)
    }
  }

  async function leaveGame() {
    if (game) {
      await gameApi.removePlayer(game.id, identity.token).catch(() => undefined)
    }
    socket.current?.close()
    setSocketCommand(null)
    setGame(null)
    setSession(null)
    resetRoundState()
    setScreen('menu')
  }

  function submitGuess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = guess.trim()
    if (!value || !session || socket.current?.readyState !== WebSocket.OPEN) return
    setGuessNotice('Проверяем слово…')
    setGuessStatus('pending')
    socket.current.send(JSON.stringify({
      type: 'send_word',
      payload: { sessionId: session.sessionId, word: value, playerToken: identity.token },
    }))
  }

  function startMatchEarly() {
    if (
      socketCommand?.kind !== 'create'
      || !session
      || game?.currentPlayers === 0
      || socket.current?.readyState !== WebSocket.OPEN
    ) return

    socket.current.send(JSON.stringify({
      type: 'start_session',
      payload: { sessionId: session.sessionId, playerToken: identity.token },
    }))
    setNotice('Запускаем игру…')
  }

  function cancelMatchStart() {
    if (
      socketCommand?.kind !== 'create'
      || !session
      || !canCancelStart
      || socket.current?.readyState !== WebSocket.OPEN
    ) return

    socket.current.send(JSON.stringify({
      type: 'cancel_session_start',
      payload: { sessionId: session.sessionId, playerToken: identity.token },
    }))
    setNotice('Отменяем запуск…')
  }

  function appendTypedLetters(value: string) {
    const letters = [...value]
      .filter((letter) => /\p{L}/u.test(letter))
      .map((letter) => ({ id: nextLetterId.current++, value: letter.toLocaleLowerCase('ru-RU') }))
    if (letters.length) {
      setGuessStatus('idle')
      setGuessNotice('')
      setAssembledLetters((current) => [...current, ...letters])
    }
  }

  async function copyCode() {
    if (!game) return
    try {
      await navigator.clipboard.writeText(game.id)
      setNotice('ID игры скопирован')
    } catch {
      setNotice(`ID игры: ${game.id}`)
    }
  }

  const modeLabel = (value?: string) => modes.find((item) => item.value === value)?.label ?? value ?? '—'
  const languageLabel = (value?: string) => languages.find((item) => item.value === value)?.label ?? (value === 'ru' || !value ? 'Русский' : value)

  function resetRoundState() {
    deadline.current = null
    setCountdown(null)
    setCanCancelStart(false)
    setTargetWord('')
    setAssembledLetters([])
    setTypingValue('')
    setGuessNotice('')
    setGuessStatus('idle')
    setFoundWords([])
    setSecondsLeft(null)
    setPlayerSummary(null)
    setPlayerResults([])
  }

  const ranking: PlayerResult[] = playerResults.length
    ? playerResults
    : playerSummary
      ? [{ playerToken: identity.token, nickname: identity.nickname, ...playerSummary }]
      : []

  return (
    <main className="wordroom">
      <header className="wr-header">
        <button className="wr-brand" onClick={() => setScreen('menu')}>
          <span className="wr-brand-mark"><b>С</b><b>Л</b><b>О</b></span>
          <span>слово<br />за слово</span>
        </button>

        <div className="wr-header-right">
          <span className={`wr-connection ${socketStatus}`}><i />{socketStatus === 'connected' ? 'сервер на связи' : socketStatus === 'connecting' ? 'подключаемся' : 'игровая комната'}</span>
          {screen !== 'menu' && (
            <button className="wr-icon" onClick={() => screen === 'create' || screen === 'browse' ? setScreen('menu') : void leaveGame()} aria-label="Назад">
              <ArrowLeft size={18} />
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className="wr-toast" role="status">
          <span>{notice}</span>
          <button onClick={() => setNotice('')} aria-label="Закрыть"><X size={16} /></button>
        </div>
      )}

      {screen === 'menu' && (
        <section className="wr-menu enter">
          <div className="wr-menu-copy">
            <p className="wr-eyebrow">СЛОВЕСНАЯ ИГРА · КОМНАТА 01</p>
            <h1>Найди слово.<br /><em>Оставь след.</em></h1>
            <p className="wr-intro">Собирайте слова из букв, играйте быстро и выигрывайте по сумме очков.</p>
            <div className="wr-menu-actions">
              <button className="wr-primary wr-big" onClick={() => setScreen('create')}>
                <Sparkles size={18} />Создать игру<ArrowRight size={17} />
              </button>
              <button className="wr-secondary wr-big" onClick={() => { void refreshGames(); setScreen('browse'); }} disabled={busy}>
                <Search size={18} />Найти игру<ArrowRight size={17} />
              </button>
            </div>
          </div>

          <div className="wr-letter-art">
            <span className="wr-tile a">С</span>
            <span className="wr-tile b">Л</span>
            <span className="wr-tile c">О</span>
            <span className="wr-tile d">В</span>
            <span className="wr-tile e">О</span>
            <span className="wr-stamp">ДУМАЙ<br />БЫСТРО</span>
            <span className="wr-art-note">Пять букв.<br />Тысячи вариантов.</span>
          </div>

          <div className="wr-player-dock">
            <span className="wr-player-avatar">{identity.nickname.trim().slice(0, 1).toUpperCase() || '?'}</span>
            <label>
              <small>ИГРОК</small>
              <input value={identity.nickname} placeholder="Ваше имя" maxLength={24} onChange={(event) => setIdentity((value) => ({ ...value, nickname: event.target.value }))} />
            </label>
            <button className="wr-token-refresh" title="Сменить токен" onClick={() => setIdentity((value) => ({ ...value, token: createPlayerToken() }))}><Settings2 size={17} /></button>
          </div>
        </section>
      )}

      {screen === 'create' && (
        <section className="wr-page enter">
          <div className="wr-page-title">
            <p className="wr-eyebrow">НОВАЯ ПАРТИЯ · НАСТРОЙКИ</p>
            <h1>Собрать игру</h1>
            <p>Выберите правила и создайте комнату.</p>
          </div>

          <div className="wr-create-form">
            <fieldset className="wr-mode-picker">
              <legend>Режим игры</legend>
              {modes.map((item) => (
                <button type="button" className={`wr-mode-option ${mode === item.value ? 'active' : ''}`} key={item.value} onClick={() => setMode(item.value)}>
                  <span className="wr-mode-mark">{item.mark}</span>
                  <span className="wr-mode-copy"><b>{item.label}</b><small>{item.detail}</small></span>
                  <i />
                </button>
              ))}
            </fieldset>

            <label className="wr-field wr-language-field">
              <span>Язык</span>
              <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                {languages.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>

            <div className="wr-form-row">
              <label className="wr-field">
                <span>Время матча</span>
                <span className="wr-number-unit">
                  <input
                    type="number"
                    value={duration}
                    onChange={(event) => setDuration(event.target.value === '' ? '' : Number(event.target.value))}
                  />
                  <small>секунд</small>
                </span>
              </label>

              <label className="wr-field">
                <span>Количество игроков</span>
                <span className="wr-stepper">
                  <button type="button" onClick={() => setMaxPlayers((value) => Math.max(1, value - 1))}>−</button>
                  <input type="number" min={1} max={MAX_PLAYERS} value={maxPlayers} onChange={(event) => setMaxPlayers(Math.min(MAX_PLAYERS, Math.max(1, Number(event.target.value) || 1)))} />
                  <button type="button" onClick={() => setMaxPlayers((value) => Math.min(MAX_PLAYERS, value + 1))}>+</button>
                </span>
              </label>
            </div>

            <button className="wr-primary wr-submit" onClick={() => void createGame()} disabled={busy}>
              {busy ? <LoaderCircle className="spin" size={18} /> : <Sparkles size={18} />}
              Создать комнату
              <ArrowRight size={17} />
            </button>
          </div>
        </section>
      )}

      {screen === 'browse' && (
        <section className="wr-page enter">
          <div className="wr-page-title wr-browse-title">
            <div>
              <p className="wr-eyebrow">ОТКРЫТЫЕ КОМНАТЫ</p>
              <h1>Найти игру</h1>
              <p>Найдите открытую игру по ID или выберите её из списка.</p>
            </div>
          </div>

          <div className="wr-filter">
            <form className="wr-id-search" onSubmit={(event) => void searchGame(event)}>
              <label htmlFor="wr-game-search">ID ИГРЫ</label>
              <div>
                <input id="wr-game-search" value={gameSearchId} onChange={(event) => setGameSearchId(event.target.value)} placeholder="Введите ID игры" />
                <button className="wr-icon" type="submit" disabled={busy || !gameSearchId.trim()} aria-label="Найти игру" title="Найти игру"><Search size={18} /></button>
              </div>
            </form>
            <label>
              <small>РЕЖИМ</small>
              <select value={filter} onChange={(event) => setFilter(event.target.value)}>
                <option value="">Все режимы</option>
                {modes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <button className="wr-secondary" onClick={() => void refreshGames()} disabled={busy}>Показать игры</button>
          </div>

          <div className="wr-table-wrap">
            <table className="wr-table">
              <thead><tr><th>АВТОР</th><th>ID ИГРЫ</th><th>ИГРОКИ</th><th>РЕЖИМ</th><th /></tr></thead>
              <tbody>
                {games.length ? games.map((item) => (
                  <tr key={item.id}>
                    <td><span className="wr-author"><i>{item.id.slice(-1).toUpperCase()}</i>Организатор</span></td>
                    <td className="wr-mono">{item.id}</td>
                    <td><span className="wr-count"><Users size={15} />{item.currentPlayers}/{item.maxPlayers}</span></td>
                    <td><span className="wr-mode-tag">{modeLabel(item.gameType)}</span></td>
                    <td><button className="wr-join" onClick={() => void joinGame(item)} disabled={busy || item.freeSlots <= 0}>{busy ? 'Подождите…' : 'Войти'}</button></td>
                  </tr>
                )) : (
                  <tr><td colSpan={5} className="wr-empty"><Search size={22} /><b>Комнат пока нет</b><span>Создайте игру или обновите список.</span></td></tr>
                )}
              </tbody>
            </table>
          </div>

        </section>
      )}

      {screen === 'lobby' && game && session && (
        <section className="wr-page enter">
          <div className="wr-page-title wr-lobby-title">
            <div>
              <p className="wr-eyebrow">КОМНАТА ОЖИДАНИЯ · {socketStatus === 'connected' ? 'ОНЛАЙН' : 'СОЕДИНЕНИЕ'}</p>
              <h1>Собираем слова</h1>
              <p>Другие игроки могут найти игру по её ID.</p>
            </div>
            <span className={`wr-connection ${socketStatus}`}><i />{socketStatus === 'connected' ? 'подключено' : socketStatus === 'connecting' ? 'соединяемся' : 'нет связи'}</span>
          </div>

          <div className="wr-lobby-grid">
            <section className="wr-panel wr-roster-panel">
              <div className="wr-panel-heading">
                <div>
                  <p className="wr-eyebrow">СОСТАВ ПАРТИИ</p>
                  <h2><Users size={18} />Игроки <span className="wr-count-pill">{game.currentPlayers}<i>/</i>{game.maxPlayers}</span></h2>
                </div>
                <span className="wr-live"><i />ОБНОВЛЯЕТСЯ</span>
              </div>

              <div className="wr-roster">
                {Array.from({ length: game.maxPlayers }, (_, index) => {
                  const player = game.players?.[index]
                  if (player) {
                    const playerName = player.nickname || knownPlayers[player.playerToken] || 'Игрок'
                    return <div className="wr-roster-row" key={player.playerToken}><span className="wr-roster-avatar">{playerName.slice(0, 1).toUpperCase()}</span><span className="wr-roster-name"><b>{formatPlayerHandle(playerName, player.playerToken)}{player.playerToken === identity.token && <em>ВЫ</em>}</b></span>{index === 0 && <Crown className="wr-crown" size={16} />}</div>
                  }
                  return <div className="wr-roster-row wr-waiting" key={`wait-${index}`}><span className="wr-roster-avatar">{index + 1}</span><span className="wr-roster-name"><b>Ожидаем игрока</b><small>ID появится после подключения</small></span><span className="wr-waiting-dot" /></div>
                })}
              </div>

              <div className="wr-session-code">
                <div><small>ID ИГРЫ</small><b>{game.id}</b></div>
                <button className="wr-secondary" onClick={() => void copyCode()}>Копировать</button>
              </div>
            </section>

            <aside className="wr-panel wr-game-facts">
              <p className="wr-eyebrow">ПРАВИЛА ПАРТИИ</p>
              <h2>{modeLabel(game.gameType)}</h2>
              <div className="wr-fact"><Clock3 size={16} /><span>Время матча</span><b>{game.durationSeconds} сек</b></div>
              <div className="wr-fact"><Languages size={16} /><span>Язык</span><b>{languageLabel(game.language)}</b></div>
              <div className="wr-fact"><Users size={16} /><span>Игроков</span><b>{game.maxPlayers}</b></div>
              <div className="wr-fact"><Gamepad2 size={16} /><span>ID игры</span><b className="wr-mono">{game.id.slice(0, 12)}…</b></div>
              <div className="wr-lobby-status">
                {countdown !== null ? <><b className="wr-countdown">{countdown}</b><span>Игра скоро начнётся</span></> : <><span className="wr-orbit"><i /></span><span>{game.currentPlayers >= game.maxPlayers ? 'Все на месте' : `Ещё ${game.maxPlayers - game.currentPlayers} до старта`}</span></>}
              </div>
              {socketCommand?.kind === 'create' && countdown === null && (
                <button className="wr-primary wr-start-match" onClick={startMatchEarly} disabled={socketStatus !== 'connected' || game.currentPlayers === 0}>
                  <ArrowRight size={16} />Начать игру
                </button>
              )}
              {socketCommand?.kind === 'create' && countdown !== null && canCancelStart && (
                <button className="wr-cancel-start" onClick={cancelMatchStart} disabled={socketStatus !== 'connected'}>
                  <X size={15} />Отменить старт
                </button>
              )}
              <button className="wr-leave" onClick={() => void leaveGame()}><DoorOpen size={15} />Покинуть комнату</button>
            </aside>
          </div>
        </section>
      )}

      {screen === 'game' && (
        <section className="wr-page wr-play enter">
          <div className="wr-game-top">
            <button className="wr-text-button" onClick={() => void leaveGame()}><ArrowLeft size={16} />Покинуть игру</button>
            <div className="wr-timer"><Clock3 size={17} />{secondsLeft !== null ? formatTime(secondsLeft) : game ? formatTime(game.durationSeconds) : '--:--'}</div>
            <span className="wr-live"><i />ПАРТИЯ ИДЁТ</span>
          </div>

          <div className="wr-word-stage">
            <p className="wr-eyebrow">СОСТАВЬ СЛОВО ИЗ БУКВ</p>
            <div className="wr-target-word">
              {targetWord ? targetLetters.map((letter, index) => (
                <button
                  key={`${letter}-${index}`}
                  type="button"
                  className={assembledLetters.some(({ sourceIndex }) => sourceIndex === index) ? 'selected' : ''}
                  aria-label={`Буква ${letter}`}
                  aria-pressed={assembledLetters.some(({ sourceIndex }) => sourceIndex === index)}
                  disabled={guessStatus === 'pending' || assembledLetters.some(({ sourceIndex }) => sourceIndex === index)}
                    onClick={() => {
                    if (guessStatus === 'pending') return
                    setGuessStatus('idle')
                    setGuessNotice('')
                    setAssembledLetters((current) => [...current, { id: nextLetterId.current++, value: letter, sourceIndex: index }])
                    typingInput.current?.focus()
                  }}
                >
                  {letter}
                </button>
              )) : <i>Ждём загаданное слово</i>}
            </div>
            <div className="wr-built-word">
              <form className="wr-built-word-form" onSubmit={submitGuess}>
                <label htmlFor="wr-built-word-input">Найденное слово</label>
                <div className={`wr-built-word-field ${guessStatus}`} onClick={() => typingInput.current?.focus()}>
                  {assembledLetters.map(({ id, value }) => <span key={id}>{value}</span>)}
                  <input
                    ref={typingInput}
                    id="wr-built-word-input"
                    aria-label="Найденное слово"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    readOnly={guessStatus === 'pending'}
                    value={typingValue}
                    onChange={(event) => {
                      const value = event.currentTarget.value
                      if (isComposing.current) {
                        setTypingValue(value)
                        return
                      }
                      appendTypedLetters(value)
                      setTypingValue('')
                    }}
                    onCompositionStart={() => { isComposing.current = true }}
                    onCompositionEnd={(event) => {
                      isComposing.current = false
                      appendTypedLetters(event.data || event.currentTarget.value)
                      setTypingValue('')
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Backspace' || event.key === 'Delete') event.preventDefault()
                      if (event.key === 'Enter' && !isComposing.current) {
                        event.preventDefault()
                        event.currentTarget.form?.requestSubmit()
                      }
                    }}
                  />
                </div>
                <button
                  className="wr-icon"
                  type="button"
                  aria-label="Стереть слово полностью"
                  title="Стереть слово полностью"
                  disabled={!guess}
                  onClick={() => {
                    setAssembledLetters([])
                    setTypingValue('')
                    setGuessStatus('idle')
                    setGuessNotice('')
                    typingInput.current?.focus()
                  }}
                >
                  <X size={16} />
                </button>
                <button className="wr-primary wr-built-word-submit" type="submit" disabled={!guess.trim() || socketStatus !== 'connected' || guessStatus === 'pending'}>
                  {guessStatus === 'pending' ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}{guessStatus === 'pending' ? 'Проверяем…' : 'Проверить'}
                </button>
              </form>
            </div>
            <small className="wr-built-word-status" role="status">{guessNotice}</small>
          </div>

          <section className="wr-panel wr-found">
            <div className="wr-panel-heading"><div><p className="wr-eyebrow">ВАШИ НАХОДКИ</p><h2>Отгаданные слова <span className="wr-count-pill">{foundWords.length}</span></h2></div></div>
            <div className="wr-word-list">
              {foundWords.length ? foundWords.map((item, index) => <span key={`${item}-${index}`}>{item}<Check size={14} /></span>) : <small>Здесь появятся принятые слова</small>}
            </div>
          </section>
        </section>
      )}

      {screen === 'results' && (
        <section className="wr-page wr-results enter">
          <div className="wr-results-head">
            <span><Crown size={24} /></span>
            <p className="wr-eyebrow">ПАРТИЯ ОКОНЧЕНА</p>
            <h1>Итоги игры</h1>
            {game && <small>{modeLabel(game.gameType)} · {game.durationSeconds} секунд</small>}
          </div>

          <div className="wr-scores">
            {ranking.length ? (
              ranking.map((result) => {
                const isCurrentPlayer = result.playerToken === identity.token
                const playerName = result.nickname || knownPlayers[result.playerToken]
                  || (isCurrentPlayer ? identity.nickname || 'Игрок' : 'Игрок')

                return (
                  <div className={`wr-score-row ${result.is_winner ? 'winner' : ''} ${isCurrentPlayer ? 'current-player' : ''}`} key={result.playerToken}>
                    <b className="wr-place">{result.is_winner ? <Crown size={18} aria-label="Победитель" /> : <span>#{result.place}</span>}</b>
                    <span className="wr-score-player"><b>{formatPlayerHandle(playerName, result.playerToken)}{isCurrentPlayer && <em>ВЫ</em>}</b></span>
                    <span className="wr-points"><b>{result.score}</b><small>очков</small></span>
                  </div>
                )
              })
            ) : (
              <div className="wr-no-results">
                <Crown size={22} />
                <b>Результаты готовы</b>
                <span>Сервер вернёт таблицу очков после финализации партии.</span>
              </div>
            )}
          </div>

          <button className="wr-primary wr-return" onClick={() => { socket.current?.close(); setGame(null); setSession(null); setPlayerSummary(null); setScreen('menu') }}>
            <ArrowLeft size={17} />В меню
          </button>
        </section>
      )}

      <footer className="wr-footer">
        <span>СЛОВО ЗА СЛОВО</span><span>ИГРА ДЛЯ ТЕХ, КТО ЛЮБИТ БУКВЫ</span><span>2026</span>
      </footer>
    </main>
  )
}

function formatTime(value: number): string {
  return `${Math.floor(value / 60).toString().padStart(2, '0')}:${Math.max(0, value % 60).toString().padStart(2, '0')}`
}

function formatPlayerHandle(nickname: string, playerToken: string): string {
  return `${nickname.trim() || 'Игрок'}#${playerToken.slice(-5)}`
}

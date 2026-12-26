import { ApiError, BASE, request } from '@/lib/api'
import { handleUnauthorized } from '@/lib/query-client'
import type { VideoDetail } from '@/types'

export const root = '/admin/recommendations'
export const keys = ['admin', 'recommendations', 'admin'] as const
export type Mode = 'daily' | 'continue' | 'blind'
export const ratings = { pick: '值得精选', like: '不错', neutral: '普通', dislike: '不喜欢' }
export type Rating = keyof typeof ratings
export type Action = 'rate' | 'skip' | 'already_seen' | 'playback_error' | 'confirm_seen' | 'ended'
type State = {
  item_id: string
  revision: number
  watch: 'unknown' | 'watching' | 'watched'
  rating: Rating | null
  disposition: 'pending' | 'rated' | 'skipped' | 'already_seen' | 'technical_error' | 'invalid'
}
export type Item = State & { vid: string; seq: number; position_ms: number }
export type Queue = { run_id: string | null; purpose: 'daily' | 'blind'; items: Item[]; next: string | null }
export type Run = { run_id: string; purpose: string; status: string; queue_size: number; created_at: string }
export type Report = {
  run_id: string
  groups: Record<string, Record<'total' | 'rated' | 'picks' | 'skipped' | 'already_seen' | 'technical_error' | 'invalid' | 'pending' | 'elapsed_ms' | 'distinct_authors', number> &
    Record<'rate' | 'coverage' | 'lift' | 'ms_per_pick' | 'max_author_share', number | null>>
  picks: { vid: string; title: string }[]
  unique_total: number
  elapsed_ms: number
}
export const runPath = (id: string) => root + '/runs/' + encodeURIComponent(id)
export function queueOptions(mode: Mode, run_id?: string, after?: string) {
  const params = { purpose: mode === 'blind' ? 'blind' : 'daily', view: mode === 'continue' ? 'continue' : undefined, size: 10, run_id, after }
  return {
    queryKey: [...keys, 'queue', params],
    queryFn: ({ signal }: { signal: AbortSignal }) => request<Queue>(root + '/queue', { params, signal }),
    staleTime: 0,
    gcTime: 0,
  }
}

export async function getSource(item: Item, signal: AbortSignal) {
  const detail = await request<VideoDetail>('/videos/' + encodeURIComponent(item.vid), { signal })
  if (detail.play_error || !detail.play_url) throw new Error('无法获取地址')
  return detail.play_url
}

export async function getPoster(item: Item, signal: AbortSignal) {
  const response = await fetch(BASE + root + '/items/' + encodeURIComponent(item.item_id) + '/poster', { credentials: 'include', signal })
  if (response.status === 401) handleUnauthorized(new ApiError(401, '登录已失效'))
  return response.ok ? response.blob() : undefined
}

// randomUUID 在局域网 HTTP 页面不可用。
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')

type EventType = Action | 'progress' | 'play' | 'exposure'
export class PlaybackSession {
  private readonly session = newId()
  private seq = 0
  private elapsed = 0
  private started: number | null = null
  private tail = Promise.resolve()
  private exposed = false
  private played = false
  private active = false
  private item: Item
  private run: string
  private update: (item: Item) => void
  video?: HTMLVideoElement
  playing = false
  closed = false

  constructor(run: string, item: Item, update: (item: Item) => void) {
    this.run = run
    this.item = item
    this.update = update
  }

  close() { this.closed = true }

  attach(video: HTMLVideoElement) { this.video = video }

  activate() {
    this.active = true
    return this.tick(this.playing)
  }

  setPlaying(active: boolean) {
    this.playing = active
    return this.tick(active)
  }

  get snapshot() { return this.item }

  private send(type: EventType, payload: Record<string, string | number> = {}, decision = false) {
    const body = { type, payload, run_id: this.run, item_id: this.item.item_id, session_id: this.session, event_id: newId(),
      revision: decision ? this.item.revision : undefined }
    const submit = async () => {
      const receipt = await request<State & { event_id: string }>(root + '/events', { method: 'POST', body, keepalive: true })
      const { item_id, revision, watch, rating, disposition } = receipt
      if (decision || revision === this.item.revision) {
        this.item = { ...this.item, item_id, revision, watch, rating, disposition }
        this.update(this.item)
      }
    }
    // 串行提交，网络重试沿用原事件 ID 与载荷。
    const task = this.tail.then(async () => {
      try { await submit() } catch (error) {
        if (!(error instanceof ApiError) || (error.status > 0 && error.status < 500) || !navigator.onLine) throw error
        await submit()
      }
    })
    this.tail = task.catch(handleUnauthorized).then(() => {})
    return task
  }

  expose() {
    if (this.exposed || document.hidden) return
    this.exposed = true
    return this.send('exposure')
  }

  tick(active: boolean) {
    const now = performance.now()
    if (this.started !== null) this.elapsed += now - this.started
    this.started = active && this.active && !document.hidden && !this.closed ? now : null
    if (this.started !== null && !this.played) {
      this.played = true
      return this.send('play')
    }
  }

  progress() {
    this.tick(this.started !== null)
    if (!this.active || !this.played || !this.video) return this.tail
    const position_ms = Math.round(this.video.currentTime * 1000)
    this.item = { ...this.item, position_ms }
    this.update(this.item)
    return this.send('progress', { seq: ++this.seq, elapsed_ms: Math.floor(this.elapsed), position_ms })
  }

  async finish(type?: Action, rating?: Rating) {
    this.video?.pause()
    this.playing = false
    this.tick(false)
    await this.progress()
    if (type) await this.send(type, rating ? { rating } : {}, type !== 'ended')
  }
}

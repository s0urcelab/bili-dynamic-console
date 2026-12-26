import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { VideoPlayer } from '@/components/video-player'
import { getPoster, getSource, type Item, type PlaybackSession } from '@/api/recommendations'
import { ApiError } from '@/lib/api'
import { handleUnauthorized } from '@/lib/query-client'

const interactive = 'button, a, input, textarea, select, [contenteditable], [role="slider"], [role="menu"], .plyr__controls, .plyr__menu'
type Props = {
  session: PlaybackSession
  item: Item
  continuous: boolean
  busy: boolean
  move: (step: number) => void
  failed: () => void
  onError: (error: unknown) => void
}

export function RecommendationPlayer({ session, item, continuous, busy, move, failed, onError }: Props) {
  const [src, setSrc] = useState('')
  const [poster, setPoster] = useState<string>()
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState(false)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const report = useEffectEvent(onError)
  const refresh = (offline = !navigator.onLine) => {
    session.setPlaying(false)
    if (session.video) void session.progress().catch(onError)
    setReady(false)
    setSrc('')
    setBlocked(false)
    if (offline) setError('网络不可用，请联网后重试')
    else if (attempt % 2 === 0) setAttempt(attempt + 1)
    else {
      setError('无法播放此视频')
      failed()
    }
  }
  const sourceFailed = useEffectEvent(refresh)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    getSource(session.snapshot, signal).then(url => {
      if (!signal.aborted) setSrc(url)
    }).catch(reason => {
      if (signal.aborted || handleUnauthorized(reason)) return
      if (reason instanceof ApiError) {
        setError('获取视频失败')
        report(reason)
      } else sourceFailed()
    })
    return () => controller.abort()
  }, [session, attempt])

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    getPoster(session.snapshot, controller.signal).then(blob => {
      if (!blob || controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setPoster(objectUrl)
    }).catch(() => {})
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [session])

  const play = (video: HTMLVideoElement) => {
    video.play().catch(reason => {
      if (session.video !== video || session.closed || reason.name === 'AbortError') return
      if (reason.name === 'NotAllowedError') setBlocked(true)
      else if (!video.error) refresh()
    })
  }
  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (busy || event.defaultPrevented || event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
      (event.target instanceof Element && event.target.closest(interactive))) return
    if (!['ArrowUp', 'ArrowDown', 'Space'].includes(event.code)) return
    event.preventDefault()
    if (event.code === 'Space') {
      const video = session.video
      if (video?.paused) {
        session.activate()?.catch(report)
        play(video)
      }
      else video?.pause()
    } else move(event.code === 'ArrowDown' ? 1 : -1)
  })

  useEffect(() => {
    let visible = false
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) session.expose()?.catch(report)
    })
    observer.observe(frame.current!)
    const save = () => { if (!session.closed) void session.progress().catch(report) }
    const visibility = () => {
      if (visible) session.expose()?.catch(report)
      session.tick(session.playing)?.catch(report)
      if (document.hidden) save()
    }
    const timer = window.setInterval(() => { if (session.playing && !document.hidden) save() }, 15000)
    window.addEventListener('keydown', keydown)
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.clearInterval(timer)
      observer.disconnect()
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', visibility)
      if (!session.closed && session.video) void session.finish().catch(() => {})
    }
  }, [session])

  function media(video: HTMLVideoElement, event: string) {
    if (session.closed) return
    if (event === 'error') {
      refresh()
      return
    }
    session.attach(video)
    if (event === 'loadedmetadata') {
      setReady(true)
      if (continuous) {
        session.activate()?.catch(onError)
        play(video)
      } else setBlocked(true)
      return
    }
    if (event === 'playing') setBlocked(false)
    const playing = (event === 'playing' || event === 'seeked') && !video.paused && !video.seeking && video.readyState >= 3
    session.setPlaying(playing)?.catch(onError)
    if (event === 'ended' && !busy) void session.finish('ended').catch(onError)
  }

  return (
    <div ref={frame} className="relative grid h-[max(14rem,calc(100dvh-22rem))] touch-pan-x place-items-center overflow-hidden rounded-xl bg-black text-white lg:h-[calc(100dvh-13rem)]"
      onClickCapture={() => session.activate()?.catch(onError)}
      onTouchStart={e => {
        touch.current = null
        if (busy || e.touches.length !== 1 || (e.target as Element).closest(interactive)) return
        touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      }}
      onTouchCancel={() => { touch.current = null }}
      onTouchEnd={e => {
        const start = touch.current
        touch.current = null
        if (busy || !start) return
        const end = e.changedTouches[0]
        const dy = end.clientY - start.y
        if (Math.abs(dy) > Math.max(60, Math.abs(end.clientX - start.x) * 1.5)) move(dy < 0 ? 1 : -1)
      }}>
      {src ? <VideoPlayer className="absolute inset-0" src={src} fit="contain" keyboardScope="page"
        initialPositionMs={item.watch === 'watched' ? 0 : item.position_ms} onMedia={media} /> :
        error ? <div className="space-y-3 text-center"><p>{error}</p>
          <Button variant="secondary" disabled={busy} onClick={() => { setError(''); setAttempt(attempt + 2 - attempt % 2) }}>重新播放</Button></div> : '加载中…'}
      {poster && !ready && !error && <img alt="" className="pointer-events-none absolute inset-0 size-full object-contain" src={poster} />}
      {blocked && <Button className="absolute z-10" onClick={() => session.video && play(session.video)}>点击播放</Button>}
    </div>
  )
}

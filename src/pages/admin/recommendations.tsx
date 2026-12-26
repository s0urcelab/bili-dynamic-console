import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { useSelectVideos } from '@/api/admin'
import { ApiError, request } from '@/lib/api'
import { handleUnauthorized } from '@/lib/query-client'
import { keys, PlaybackSession, queueOptions, ratings, root, runPath, type Action, type Item, type Mode, type Rating, type Report, type Run } from '@/api/recommendations'
import { RecommendationSnapshots } from './recommendation-snapshots'
import { RecommendationPlayer } from './recommendation-player'

const tabs = { daily: '日常', continue: '继续看', blind: '盲评', reports: '封存报告', snapshots: '样本准备' }
type Tab = keyof typeof tabs
const status = { pending: '待处理', rated: '已评价', skipped: '已跳过', already_seen: '以前看过', technical_error: '技术失败', invalid: '已失效' }
type Feed = { run: string | null; items: Item[]; next: string | null; index: number; session?: PlaybackSession }

export function RecommendationsPage() {
  const location = useLocation()
  const [continuous, setContinuous] = useState(Boolean(location.state?.startRecommendations))
  const [tab, setTab] = useState<Tab>('daily')
  const [version, setVersion] = useState(0)
  const [reportId, setReportId] = useState('')
  const [feed, setFeed] = useState<Feed>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const lock = useRef(false)
  const client = useQueryClient()
  const blind = tab === 'blind'
  const item = feed?.items[feed.index]
  const session = feed?.session
  const pending = blind && item?.disposition === 'pending'

  function showError(reason: unknown) {
    if (handleUnauthorized(reason)) return
    if (reason instanceof ApiError && [409, 410].includes(reason.status)) {
      setExpired(true)
      setError(reason.status === 409 ? '评价或批次已更新，请重新加载。' : '条目已失效，请重新加载。')
      session?.video?.pause()
    } else setError('请求失败，请检查网络后重试。')
  }

  function enter(run: string | null, items: Item[], next: string | null, index: number) {
    const current = items[index]
    const playback: PlaybackSession | undefined = run && current ? new PlaybackSession(run, current, updated => {
      setFeed(prev => prev?.session && prev.session === playback ? {
        ...prev, items: prev.items.map(i => i.item_id === updated.item_id ? updated : i),
      } : prev)
    }) : undefined
    setFeed({ run, items, next, index, session: playback })
  }

  const startError = useEffectEvent(showError)
  useEffect(() => {
    if (tab === 'snapshots' || tab === 'reports') return
    let cancelled = false
    async function start(mode: Mode) {
      const first = await client.fetchQuery(queueOptions(mode))
      const items = [...first.items]
      let next = first.next
      const index = () => mode === 'blind' ? items.findIndex(i => i.disposition === 'pending') : (items.length ? 0 : -1)
      while (!cancelled && first.run_id && next && index() < 0) {
        const page = await client.fetchQuery(queueOptions(mode, first.run_id, next))
        if (page.run_id !== first.run_id || page.next === next) throw new ApiError(409, '批次已更新')
        items.push(...page.items)
        next = page.next
      }
      if (!cancelled) enter(first.run_id, items, next, index() < 0 ? items.length : index())
    }
    void start(tab).catch(reason => { if (!cancelled) startError(reason) })
    return () => { cancelled = true }
  }, [client, tab, version])

  // 检查活动批次时不替换播放中的条目。
  const checkRun = useEffectEvent(async () => {
    if (!feed?.run || tab === 'snapshots' || tab === 'reports' || expired || lock.current || document.hidden) return
    const current = feed.session
    const active = await client.fetchQuery(queueOptions(tab)).catch(() => null)
    if (!active || active.run_id === feed.run || current?.closed || lock.current) return
    await current?.finish().catch(() => {})
    if (!current?.closed) showError(new ApiError(409, '批次已更新'))
  })
  useEffect(() => {
    const timer = window.setInterval(checkRun, 60000)
    window.addEventListener('focus', checkRun)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', checkRun)
    }
  }, [])

  function reset(target: Tab) {
    session?.close()
    setExpired(false)
    setError('')
    setFeed(undefined)
    setContinuous(true)
    setTab(target)
    setVersion(v => v + 1)
  }

  async function transact(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try { await task() } catch (reason) { showError(reason) }
    finally { lock.current = false; setBusy(false) }
  }

  function change(target: Tab) {
    void transact(async () => {
      if (!expired) await session?.finish()
      reset(target)
    })
  }

  function move(step: number, action?: Action, rating?: Rating) {
    if (expired || !feed?.run || tab === 'snapshots' || tab === 'reports' || (step > 0 && pending && !action)) return
    const run = feed.run
    const index = feed.index + step
    if (index < 0 || (step < 0 && blind && feed.items[index]?.disposition === 'pending')) return
    void transact(async () => {
      await session?.finish(action, rating)
      if (!step) return
      const items = [...feed.items]
      if (session) items[feed.index] = session.snapshot
      let next = feed.next
      while (!items[index] && next) {
        const page = await client.fetchQuery(queueOptions(tab, run, next))
        if (page.run_id !== run || page.next === next) throw new ApiError(409, '批次已更新')
        items.push(...page.items)
        next = page.next
      }
      session?.close()
      setContinuous(true)
      enter(run, items, next, index)
    })
  }

  const shortcuts = useEffectEvent((e: KeyboardEvent) => {
    if (!session || busy || expired || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
      document.fullscreenElement || (e.target instanceof Element && e.target.closest('input,textarea,select,button,a,[contenteditable],[role="slider"],.plyr__controls,.plyr__menu'))) return
    const rating = (Object.keys(ratings) as Rating[])[Number(e.key) - 1]
    if (rating) move(1, 'rate', rating)
    else if (e.code === 'KeyS' && item?.disposition !== 'rated') move(1, 'skip')
    else if (e.key === 'Escape') session.video?.pause()
    else return
    e.preventDefault()
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [])

  function seal(run: string) {
    void transact(async () => {
      await session?.finish()
      let after: string | undefined
      let count = 0
      do {
        const page = await client.fetchQuery(queueOptions('blind', run, after))
        if (page.run_id !== run || page.next === after) throw new ApiError(409, '批次已更新')
        count += page.items.filter(i => i.disposition === 'pending').length
        after = page.next ?? undefined
      } while (after)
      if (!window.confirm('还有 ' + count + ' 条未完成。封存后将无法继续评价或改评，确定封存？')) return
      await request(runPath(run) + '/seal', { method: 'POST', body: { confirm: true } })
      setReportId(run)
      reset('reports')
    })
  }

  return (
    <section className="mx-auto max-w-7xl space-y-3">
      <div className="flex flex-wrap items-center gap-1">
        {(Object.keys(tabs) as Tab[]).map(t => <Button key={t} size="sm" disabled={busy} aria-pressed={tab === t}
          variant={tab === t ? 'default' : 'ghost'} onClick={() => { if (tab !== t) change(t) }}>{tabs[t]}</Button>)}
        {blind && feed?.run && <Button className="ml-auto" disabled={busy || expired} size="sm" variant="outline" onClick={() => seal(feed.run!)}>封存</Button>}
      </div>
      {error && <div role="alert" className="flex items-center gap-2 text-sm text-destructive">{error}
        <Button variant="outline" disabled={busy} size="sm" onClick={() => change(tab)}>重新加载</Button></div>}
      {tab === 'snapshots' ? <RecommendationSnapshots /> : tab === 'reports' ? <Reports id={reportId} select={setReportId} /> : !feed ? (!error && '正在获取队列…') :
        !item || !session ? <div className="space-y-4 rounded-xl border p-10 text-center">
          <p>{!feed.run ? '等待分析结果' : tab === 'continue' ? '暂无可继续观看的视频' : '当前队列已完成'}</p>
          {feed.index > 0 && <Button disabled={busy || expired} variant="outline" onClick={() => move(-1)}>上一条</Button>}
          <Button className="ml-2" disabled={busy} onClick={() => change(tab)}>刷新</Button>
        </div> :
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-6">
          <RecommendationPlayer key={item.item_id} session={session} continuous={continuous} item={item} busy={busy || expired} move={move}
            failed={() => move(0, 'playback_error')} onError={showError} />
          <fieldset disabled={busy || expired} className="flex min-w-0 flex-col justify-center gap-3">
            <div className="flex items-center justify-between text-sm text-muted-foreground" aria-live="polite">
              <span>{status[item.disposition]}{item.rating && ' · ' + ratings[item.rating]}</span>
              <span>{item.watch === 'watched' ? '已看完' : item.watch === 'watching' ? '观看中' : '未看'}</span>
            </div>
            <div className="grid grid-cols-4 gap-2 lg:grid-cols-2">
              {(Object.keys(ratings) as Rating[]).map(r => <Button key={r} size="sm" variant={item.rating === r ? 'default' : 'outline'}
                onClick={() => move(1, 'rate', r)}>{ratings[r]}</Button>)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" disabled={item.disposition === 'rated'} onClick={() => move(1, 'skip')}>明确跳过</Button>
              <Button variant="secondary" disabled={item.disposition === 'rated'} onClick={() => move(1, 'already_seen')}>以前看过</Button>
              <Button variant="outline" disabled={feed.index === 0} onClick={() => move(-1)}>↑ 上一条</Button>
              <Button variant="outline" disabled={pending} onClick={() => move(1)}>↓ 下一条</Button>
            </div>
            <p className="hidden text-xs text-muted-foreground lg:block">1–4 按顺序评价 · S 跳过 · Esc 暂停</p>
            <p className="text-xs leading-5 text-muted-foreground">{blind ? '盲评需明确处理后才能前进。值得精选仅记录偏好，不会公开。' : '上下滑动切换，空格播放或暂停。切换不会自动评价。'}</p>
          </fieldset>
        </div>}
    </section>
  )
}

function Reports({ id, select }: { id: string; select: (id: string) => void }) {
  const runs = useQuery({ queryKey: [...keys, 'blind', 'runs'], staleTime: 0,
    queryFn: () => request<{ items: Run[] }>(root + '/runs', { params: { purpose: 'blind' } }) })
  const sealed = runs.data?.items.filter(run => run.status === 'sealed') ?? []
  const current = sealed.find(run => run.run_id === id) ?? sealed[0]
  if (runs.error) return <Button onClick={() => runs.refetch()}>重新获取批次</Button>
  if (!current) return <p>{runs.isPending ? '加载中…' : '暂无封存报告'}</p>
  return <div className="space-y-5">
    <select className="max-w-full rounded-lg border bg-background p-2" aria-label="已封存批次" value={current.run_id} onChange={e => select(e.target.value)}>
      {sealed.map(run => <option key={run.run_id} value={run.run_id}>{new Date(run.created_at).toLocaleString()} · {run.queue_size} 条 · {run.run_id}</option>)}
    </select>
    <SealedReport key={current.run_id} run={current.run_id} />
  </div>
}

const groupNames: Record<string, string> = { random: '随机对照', visual: '视觉相似', fused: '融合排序', new_author: '新作者' }
const percent = (n: number | null) => n == null ? '—' : (100 * n).toFixed(1) + '%'

function SealedReport({ run }: { run: string }) {
  const report = useQuery({ queryKey: [...keys, 'blind', run, 'report'],
    queryFn: () => request<Report>(runPath(run) + '/report') })
  const [checked, setChecked] = useState<string[]>([])
  const publish = useSelectVideos()
  if (report.error) return <Button onClick={() => report.refetch()}>重新获取报告</Button>
  if (!report.data) return <p>加载中…</p>
  const { unique_total, elapsed_ms, groups, picks } = report.data
  return <>
    <h2 className="font-medium">去重共 {unique_total} 条 · 观看 {(elapsed_ms / 1000).toFixed(1)} 秒</h2>
    <div className="grid gap-3 md:grid-cols-2">
      {Object.entries(groups).map(([name, g]) => <div key={name} className="space-y-2 rounded-xl border p-4 text-sm">
        <h3 className="font-medium">{groupNames[name] ?? name} · {g.total} 条 · {(g.elapsed_ms / 1000).toFixed(1)} 秒</h3>
        <p>命中率 {percent(g.rate)} · 覆盖率 {percent(g.coverage)} · 相对随机 {g.lift == null ? '—' : g.lift.toFixed(2) + ' 倍'}</p>
        <p>每命中耗时 {g.ms_per_pick == null ? '—' : (g.ms_per_pick / 1000).toFixed(1) + ' 秒'} · 作者 {g.distinct_authors} 位 · 最高占比 {percent(g.max_author_share)}</p>
        <p>已评价 {g.rated}（值得精选 {g.picks}） · 跳过 {g.skipped} · 以前看过 {g.already_seen}</p>
        <p>技术失败 {g.technical_error} · 失效 {g.invalid} · 未完成 {g.pending}</p>
      </div>)}
    </div>
    <h2 className="font-medium">值得精选 · {picks.length} 条</h2>
    {picks.map(p => <label key={p.vid} className="flex items-center gap-3 text-sm">
      <input type="checkbox" checked={checked.includes(p.vid)} disabled={publish.isPending} onChange={e => setChecked(e.target.checked ? [...checked, p.vid] : checked.filter(v => v !== p.vid))} />
      {p.title || p.vid}</label>)}
    <Button disabled={!checked.length || publish.isPending} onClick={() => {
      if (window.confirm('确认将勾选的 ' + checked.length + ' 条稿件公开发布到精选列表？')) {
        publish.mutate({ vids: checked, selected: true }, { onSuccess: () => setChecked([]) })
      }
    }}>公开发布所选（{checked.length}）</Button>
  </>
}

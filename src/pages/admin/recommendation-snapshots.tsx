import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { request } from '@/lib/api'
import { keys, root } from '@/api/recommendations'

type Snapshot = {
  snapshot_id: string
  phase: 'baseline' | 'frozen'
  purpose: 'blind' | 'daily'
  seed: number
  stale: number
  created_at: string
  counts: { reference: number; candidate?: number; added?: number; removed?: number }
}
const path = root + '/snapshots'
const queryKey = [...keys, 'snapshots']
const label = (s: Snapshot) => new Date(s.created_at).toLocaleString() + ' · ' + s.snapshot_id.slice(0, 8)

export function RecommendationSnapshots() {
  const client = useQueryClient()
  const [purpose, setPurpose] = useState<Snapshot['purpose']>('blind')
  const [selected, setSelected] = useState('')
  const [exclude, setExclude] = useState('')
  const snapshots = useQuery({
    queryKey, staleTime: 0,
    queryFn: () => request<{ items: Snapshot[]; analysis_enabled: boolean }>(path),
  })
  const items = snapshots.data?.items.filter(s => s.purpose === purpose) ?? []
  const bases = items.filter(s => s.phase === 'baseline')
  const base = bases.find(s => s.snapshot_id === selected) ?? bases[0]
  const frozen = items.filter(s => s.phase === 'frozen')
  const mutation = useMutation({
    mutationFn: (phase: Snapshot['phase']) => request<Snapshot>(path, { method: 'POST', body: {
      purpose, phase, seed: 42,
      ...(phase === 'frozen' ? { baseline_id: base?.snapshot_id, exclude_vids: exclude.split(/[s,，]+/).filter(Boolean) } : {}),
    } }),
    onSuccess: async (s) => {
      if (s.phase === 'baseline') setSelected(s.snapshot_id)
      await client.invalidateQueries({ queryKey })
    },
  })
  if (snapshots.isPending) return <p>正在读取快照…</p>
  if (snapshots.error) return <Button onClick={() => snapshots.refetch()}>重新获取快照</Button>
  return <fieldset className="mx-auto max-w-3xl space-y-5 text-sm" disabled={mutation.isPending}>
    <div className="flex gap-2">
      {(['blind', 'daily'] as const).map(p => <Button key={p} variant={purpose === p ? 'default' : 'outline'} size="sm"
        onClick={() => { setPurpose(p); setSelected(''); setExclude(''); mutation.reset() }}>{p === 'blind' ? '盲评样本' : '日常样本'}</Button>)}
    </div>
    {!snapshots.data.analysis_enabled && <p role="alert" className="text-destructive">分析接口尚未启用，请先在 NAS 配置 ANALYSIS_TOKEN_SHA256。</p>}
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">1 · 保存清理前的精选名单</h2>
      <p className="text-muted-foreground">仅保存当前精选的身份，不会修改公开状态。已有基线时可直接选择。</p>
      <Button variant="outline" onClick={() => mutation.mutate('baseline')}>保存当前基线</Button>
    </section>
    {base && <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-medium">2 · 冻结本轮样本</h2>
      <select className="w-full rounded-md border bg-background p-2" aria-label="清理前基线" value={base.snapshot_id} onChange={e => setSelected(e.target.value)}>
        {bases.map(s => <option key={s.snapshot_id} value={s.snapshot_id}>{label(s)} · 精选 {s.counts.reference} 条</option>)}
      </select>
      <p className="text-muted-foreground">{purpose === 'blind' ? '只从 NAS 纯本地暂存稿中选取候选。' : '候选包含本地和云端稿件。'}可在下方排除自动精选，无须取消公开。</p>
      <textarea className="min-h-20 w-full rounded-md border bg-background p-2" value={exclude} onChange={e => setExclude(e.target.value)} aria-label="排除稿件" placeholder="可选：完整 vid，以换行、空格或逗号分隔" />
      <Button onClick={() => mutation.mutate('frozen')}>冻结并生成快照 ID</Button>
    </section>}
    {mutation.error && <p role="alert" className="text-destructive">{mutation.error.message}</p>}
    {frozen.length > 0 && <section className="space-y-3">
      <h2 className="font-medium">3 · 在开发机运行分析</h2>
      <p className="text-muted-foreground">配置好模型和 NAS 凭据后，在 vid-filter-worker 根目录执行。成功后自动启用排名，盲评需先封存上一批。</p>
      {frozen.map(s => <div key={s.snapshot_id} className="space-y-2 rounded-xl border p-4">
        <p>{label(s)} · 参考 {s.counts.reference} · 候选 {s.counts.candidate} · 取消精选 {s.counts.removed}</p>
        {s.stale ? <span className="text-muted-foreground">包含已删除稿件，需重新冻结。</span> : <code className="block select-all break-all rounded bg-muted p-2">./dist/vid-filter-worker/vid-filter-worker.exe run --snapshot {s.snapshot_id} --seed {s.seed} --incremental</code>}
      </div>)}
    </section>}
  </fieldset>
}

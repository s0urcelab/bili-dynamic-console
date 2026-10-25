import { useState } from 'react'
import { TriangleAlertIcon } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { DStatusBadge } from '@/components/dstatus-badge'
import { Spinner } from '@/components/states'
import { VideoPlayer } from '@/components/video-player'
import { useSetOwner, useUpSearch } from '@/api/admin'
import { useUps, useVideoDetail } from '@/api/public'
import { useDebounced } from '@/hooks/use-debounced'
import { imgUrl, upOf } from '@/lib/video'
import type { Up, Video } from '@/types'

export function OwnerDialog({ video, onOpenChange }: { video: Video | null; onOpenChange: (open: boolean) => void }) {
  const [search, setSearch] = useState('')
  const keyword = useDebounced(search.trim())
  const recent = useUps()
  const searched = useUpSearch(keyword)
  const setOwner = useSetOwner()
  const list: Up[] = keyword ? (searched.data ?? []) : (recent.data?.items ?? [])
  const loading = keyword ? searched.isFetching : recent.isPending
  return (
    <Dialog
      open={!!video}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setSearch('')
      }}
    >
      <DialogContent className="p-0 sm:max-w-md">
        <DialogHeader className="px-4 pt-4">
          <DialogTitle>修改归属 UP 主</DialogTitle>
          <DialogDescription className="truncate">{video?.title}</DialogDescription>
        </DialogHeader>
        <Command shouldFilter={false} className="rounded-none border-t">
          <CommandInput placeholder="搜索 UP 主昵称..." value={search} onValueChange={setSearch} />
          <CommandList className="max-h-72">
            {loading ? (
              <div className="grid place-items-center py-6">
                <Spinner />
              </div>
            ) : (
              <CommandEmpty>{keyword ? '未找到相关 UP 主' : '输入昵称搜索 UP 主'}</CommandEmpty>
            )}
            {!!list.length && (
              <CommandGroup heading={keyword ? '搜索结果' : '最近更新'}>
                {list.map((u) => (
                  <CommandItem
                    key={u.uid}
                    value={String(u.uid)}
                    disabled={setOwner.isPending}
                    onSelect={() =>
                      video && setOwner.mutate({ vid: video.vid, uid: u.uid, uname: u.uname }, { onSuccess: () => onOpenChange(false) })
                    }
                    className="gap-3"
                  >
                    <Avatar className="size-7">
                      <AvatarImage src={imgUrl(u.avatar)} referrerPolicy="no-referrer" />
                      <AvatarFallback>{u.uname.slice(0, 1)}</AvatarFallback>
                    </Avatar>
                    <span className="flex-1 truncate">{u.uname}</span>
                    {video && u.uid === upOf(video).uid && <Badge variant="secondary">当前</Badge>}
                    <span className="font-mono text-xs text-muted-foreground">{u.uid}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

export function PreviewDialog({ video, onOpenChange }: { video: Video | null; onOpenChange: (open: boolean) => void }) {
  const { data, isPending } = useVideoDetail(video?.vid)
  const info = video?.video_info

  return (
    <Dialog open={!!video} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-4xl">
        {video && (
          <>
            <div className="bg-black">
              {isPending ? (
                <Skeleton className="aspect-video rounded-none" />
              ) : data?.play_url ? (
                <VideoPlayer src={data.play_url} poster={imgUrl(video.cover)} autoplay />
              ) : (
                <div className="grid aspect-video place-items-center text-sm text-white/80">
                  <p className="flex items-center gap-2">
                    <TriangleAlertIcon className="size-4 text-warning" />
                    {data?.play_error || '无法获取播放地址'}
                  </p>
                </div>
              )}
            </div>
            <div className="space-y-3 p-4">
              <DialogHeader>
                <DialogTitle className="pr-6">{video.title}</DialogTitle>
                <DialogDescription>
                  {upOf(video).uname} · {video.pdstr}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <DStatusBadge dstatus={video.dstatus} label={video.dstatus_label} />
                {video.low_res && <Badge className="bg-warning/15 text-warning">已保留低分辨率版本</Badge>}
                {info && (
                  <>
                    <Badge variant="outline" className="font-mono">
                      {info.width}×{info.height}
                    </Badge>
                    <Badge variant="outline" className="font-mono">
                      {info.fps} fps
                    </Badge>
                    <Badge variant="outline" className="font-mono">
                      {(info.bitrate / 1e6).toFixed(1)} Mbps
                    </Badge>
                  </>
                )}
                {video.max_quality && <span className="text-muted-foreground">最高画质 {video.max_quality}</span>}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

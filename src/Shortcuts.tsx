import { useRef, useState } from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  rectSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Check, GripVertical, Plus, X } from 'lucide-react'
import { byIds, findSites, useApp, type Site } from './model'
import { Actions, IconButton, Modal, Select, SiteIcon, TextFilter } from './ui'

function Item({ site, remove }: { site: Site; remove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: site.id,
  })
  return (
    <div
      ref={setNodeRef}
      className={`pinned ${isDragging ? 'dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <button
        className="drag-handle"
        {...attributes}
        {...listeners}
        type="button"
        aria-label={`拖动 ${site.name} 排序`}
      >
        <GripVertical size={15} />
        <SiteIcon site={site} size={22} />
        <span>{site.name}</span>
      </button>
      <IconButton title={`移除 ${site.name}`} onClick={remove}>
        <X size={14} />
      </IconButton>
    </div>
  )
}

export function EditShortcuts({ initial }: { initial?: string[] }) {
  const { data, save, open, notify, sites } = useApp()
  const [ids, setIds] = useState(() => (initial || data.shortcuts).filter((id) => sites.has(id)))
  const [query, filter] = useState('')
  const [category, choose] = useState('all')
  const [pending, setPending] = useState(false)
  const droppedAt = useRef(-1)
  const pinned = byIds(ids, sites)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const items =
    category === 'all'
      ? data.links
      : category === 'favorites'
        ? byIds(data.favorites, sites)
        : data.links.filter((s) => s.category === category)
  const results = findSites(items, query, data.categories)
  function toggle(id: string) {
    if (ids.includes(id)) setIds(ids.filter((item) => item !== id))
    else if (ids.length >= 16) notify('快捷访问最多可添加 16 个网址', true)
    else setIds([...ids, id])
  }
  function dragEnd({ active, collisions, over }: DragEndEvent) {
    // On a quick keyboard drop, `over` can still describe the previous render.
    // closestCenter already computed the destination for the final transform.
    const target = collisions?.[0]?.id ?? over?.id
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(target))
    droppedAt.current = to
    if (from >= 0 && to >= 0 && from !== to) setIds(arrayMove(ids, from, to))
  }
  async function submit() {
    setPending(true)
    if (await save('shortcuts', 'PUT', { ids }, '快捷访问已更新')) open(null)
    setPending(false)
  }
  return (
    <Modal
      title="编辑快捷访问"
      description="拖动已选应用来调整顺序，最多添加 16 个。"
      wide
      className="quick-modal"
    >
      <div className="modal-body">
        <div className="selected-head">
          已选应用 <span>{ids.length} / 16</span>
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={dragEnd}
          accessibility={{
            screenReaderInstructions: {
              draggable: '按空格键开始移动，用方向键排序。再按空格键放下，或按 Esc 取消。',
            },
            announcements: {
              onDragStart: ({ active }) => `开始移动 ${sites.get(String(active.id))?.name || '应用'}`,
              onDragOver: ({ over }) => (over ? `第 ${ids.indexOf(String(over.id)) + 1} 位` : '已移出列表'),
              onDragEnd: () => droppedAt.current >= 0 ? `已放到第 ${droppedAt.current + 1} 位` : '顺序未更改',
              onDragCancel: () => '已取消移动',
            },
          }}
        >
          <SortableContext items={ids} strategy={rectSortingStrategy}>
            <div className="selected-apps">
              {pinned.map((site) => (
                <Item key={site.id} site={site} remove={() => toggle(site.id)} />
              ))}
              {!pinned.length && <p className="nothing">从下面的列表中添加应用</p>}
            </div>
          </SortableContext>
        </DndContext>
        <div className="toolbar">
          <TextFilter value={query} onChange={filter} placeholder="搜索应用或网址" />
          <Select
            label="选择应用分类"
            value={category}
            onChange={choose}
            choices={[
              ['all', '全部分类'],
              ['favorites', '我的收藏'],
              ...data.categories.map<[string, string]>((c) => [c.id, c.name]),
            ]}
          />
        </div>
        <div className="site-picker">
          {results.map((site) => {
            const chosen = ids.includes(site.id)
            return (
              <button type="button" key={site.id} aria-pressed={chosen} onClick={() => toggle(site.id)}>
                <SiteIcon site={site} size={24} />
                <span>{site.name}</span>
                {chosen ? <Check size={17} /> : <Plus size={16} />}
              </button>
            )
          })}
          {!results.length && <p className="nothing">没有匹配的应用</p>}
        </div>
      </div>
      <Actions
        pending={pending}
        onSubmit={submit}
        extra={
          <button
            type="button"
            className="text-button"
            disabled={ids.length >= 16}
            onClick={() => open({ kind: 'link', personal: true, shortcutDraft: ids })}
          >
            <Plus size={15} />
            添加新网址
          </button>
        }
      />
    </Modal>
  )
}

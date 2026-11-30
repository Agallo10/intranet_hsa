import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  ChevronRight,
  Download,
  Eye,
  FileText,
  Layers,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, getErrorMessage } from '../lib/api'
import { authedUrl } from '../lib/token'
import type {
  AreaDto,
  CategoryDto,
  ContentDto,
  ContentHeaderExtraction,
  ContentStatsDto,
  DocumentTableColumn,
  DocumentTableConfigDto,
  ListResponse,
} from '../lib/types'
import { documentSchema, type DocumentValues } from '../lib/validations'
import { useAuth } from '../features/auth/AuthContext'
import { DataTable } from '../components/data-table/data-table'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { BulkUploadDialog } from '../components/BulkUploadDialog'
import type { LegacyColumnDef } from '@tanstack/react-table/legacy'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'

function formatDate(value: string): string {
  const [y, m, d] = value.split('-')
  if (!y || !m || !d) return value
  return `${d}/${m}/${y}`
}

const isPdf = (mime: string | null) => mime === 'application/pdf'

const isPdfFile = (file: File) =>
  file.type === 'application/pdf' || /\.pdf$/i.test(file.name)

function fileTypeLabel(mime: string | null): string {
  if (!mime) return '—'
  if (mime === 'application/pdf') return 'PDF'
  if (
    mime === 'application/msword' ||
    mime.includes('wordprocessingml')
  )
    return 'Word'
  if (mime === 'application/vnd.ms-excel' || mime.includes('spreadsheetml'))
    return 'Excel'
  if (
    mime === 'application/vnd.ms-powerpoint' ||
    mime.includes('presentationml')
  )
    return 'PowerPoint'
  if (mime.startsWith('video/')) return 'Video'
  if (mime.startsWith('audio/')) return 'Audio'
  return 'Otro'
}

type DocumentsView = 'todos' | 'area' | 'categoria'

type DocumentGroupPage = {
  groupBy: Exclude<DocumentsView, 'todos'>
  groupId: string | null
  search: string
  columns: LegacyColumnDef<ContentDto>[]
  showTitle: boolean
}

const PAGE_SIZE = 50

export function Documentos() {
  const { user } = useAuth()
  const canPublish =
    user?.role === 'admin' ||
    user?.role === 'editor' ||
    user?.role === 'gestor_documental'
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [view, setView] = useState<DocumentsView>('todos')
  const [search, setSearch] = useState('')
  const [listSearch, setListSearch] = useState('')
  const [groupSearch, setGroupSearch] = useState('')
  const [groupsQuerySearch, setGroupsQuerySearch] = useState('')
  const [page, setPage] = useState(1)
  const [expandedGroups, setExpandedGroups] = useState<string[]>([])
  const [editing, setEditing] = useState<ContentDto | null>(null)
  const [previewing, setPreviewing] = useState<ContentDto | null>(null)
  const searchTimer = useRef<number | null>(null)
  const groupTimer = useRef<number | null>(null)

  const documentsQuery = useQuery({
    queryKey: ['contents', 'documents', page, listSearch],
    queryFn: async () => {
      const res = await api.get<ListResponse<ContentDto>>('/contents', {
        params: {
          type: 'document',
          limit: PAGE_SIZE,
          page,
          q: listSearch || undefined,
        },
      })
      return res.data
    },
    placeholderData: (previous) => previous,
  })

  const statsQuery = useQuery({
    queryKey: ['contents', 'stats', view, groupsQuerySearch],
    enabled: view !== 'todos',
    queryFn: async () => {
      const res = await api.get<ContentStatsDto>('/contents/stats', {
        params: {
          groupBy: view === 'area' ? 'area' : 'category',
          type: 'document',
          q: groupsQuerySearch || undefined,
        },
      })
      return res.data
    },
  })

  const tableConfigQuery = useQuery({
    queryKey: ['settings', 'document-table'],
    queryFn: async () => {
      const res = await api.get<DocumentTableConfigDto>(
        '/settings/document-table',
      )
      return res.data
    },
    staleTime: 60_000,
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/contents/${id}`)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contents'] })
    },
  })

  async function download(content: ContentDto) {
    const res = await api.get(`/contents/${content.id}/file`, {
      responseType: 'blob',
    })
    const url = window.URL.createObjectURL(res.data as Blob)
    const a = document.createElement('a')
    a.href = url
    a.download = content.originalName ?? 'documento'
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.URL.revokeObjectURL(url)
  }

  const canEditDoc = (content: ContentDto) =>
    user?.role === 'admin' || content.uploadedBy?.id === user?.id

  const columns: LegacyColumnDef<ContentDto>[] = [
    {
      id: 'title',
      accessorKey: 'title',
      header: 'Documento',
      cell: ({ row }) => (
        <button
          title={row.original.title}
          className="flex max-w-[300px] items-center gap-2 font-medium hover:underline"
          onClick={() => setPreviewing(row.original)}
        >
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{row.original.title}</span>
        </button>
      ),
    },
    {
      id: 'code',
      accessorKey: 'code',
      header: 'Código',
      cell: ({ row }) => row.original.code ?? '—',
    },
    {
      id: 'type',
      accessorFn: (row) => fileTypeLabel(row.mimeType),
      header: 'Tipo',
      cell: ({ row }) => fileTypeLabel(row.original.mimeType),
    },
    {
      id: 'version',
      accessorKey: 'version',
      header: 'Versión',
      cell: ({ row }) => row.original.version ?? '—',
    },
    {
      id: 'area',
      accessorFn: (row) => row.area?.name ?? '',
      header: 'Área',
      cell: ({ row }) => row.original.area?.name ?? '—',
    },
    {
      id: 'category',
      accessorFn: (row) => row.category?.name ?? '',
      header: 'Categoría',
      cell: ({ row }) => row.original.category?.name ?? '—',
    },
    {
      id: 'date',
      header: 'Fecha',
      accessorFn: (row) => row.updateDate ?? row.elaborationDate ?? '',
      cell: ({ row }) => {
        const d = row.original.updateDate ?? row.original.elaborationDate
        return d ? formatDate(d) : '—'
      },
    },
    {
      id: 'actions',
      header: 'Acciones',
      cell: ({ row }) => {
        const content = row.original
        return (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Ver documento"
              onClick={() => setPreviewing(content)}
            >
              <Eye className="size-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => download(content)}
            >
              <Download className="size-4" />
              Descargar
            </Button>
            {canEditDoc(content) && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Editar documento"
                onClick={() => setEditing(content)}
              >
                <Pencil className="size-4" />
              </Button>
            )}
            {canEditDoc(content) && (
              <ConfirmDialog
                title="Eliminar documento"
                description="El documento y su archivo se eliminarán permanentemente."
                confirmLabel="Eliminar"
                onConfirm={() => deleteMutation.mutate(content.id)}
                trigger={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Eliminar documento"
                  >
                    <Trash2 className="size-4 text-destructive" />
                  </Button>
                }
              />
            )}
          </div>
        )
      },
    },
  ]

  const configuredColumns =
    tableConfigQuery.data?.columns ??
    ([
      'title',
      'code',
      'type',
      'version',
      'area',
      'category',
      'date',
    ] as DocumentTableColumn[])

  const visibleColumns = columns.filter(
    (column) =>
      column.id === 'actions' ||
      configuredColumns.includes(column.id as DocumentTableColumn),
  )
  const showTitle = configuredColumns.includes('title')
  const documents = documentsQuery.data?.items ?? []
  const totalDocuments = documentsQuery.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalDocuments / PAGE_SIZE))
  const groups = statsQuery.data?.groups ?? []

  function handleSearch(value: string) {
    setSearch(value)
    if (searchTimer.current) window.clearTimeout(searchTimer.current)
    searchTimer.current = window.setTimeout(() => {
      setListSearch(value)
      setPage(1)
    }, 300)
  }

  function handleGroupSearch(value: string) {
    setGroupSearch(value)
    if (groupTimer.current) window.clearTimeout(groupTimer.current)
    groupTimer.current = window.setTimeout(() => {
      setGroupsQuerySearch(value)
      setExpandedGroups([])
    }, 300)
  }

  function toggleGroup(key: string) {
    setExpandedGroups((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    )
  }

  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-0 flex-col">
      <div className="mb-6 flex shrink-0 items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Documentos</h1>
          <p className="text-sm text-muted-foreground">
            Documentos, protocolos y formatos de calidad descargables
          </p>
        </div>
        {canPublish && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setBulkOpen(true)}>
              <Layers className="size-4" />
              Carga masiva
            </Button>
            <Button onClick={() => setOpen(true)}>
              <Plus className="size-4" />
              Subir documento
            </Button>
          </div>
        )}
      </div>

      <div className="mb-4 flex shrink-0 flex-wrap items-center gap-2">
        <div className="flex rounded-md border bg-muted/40 p-1">
          {(
            [
              ['todos', 'Todos'],
              ['area', 'Por área'],
              ['categoria', 'Por categoría'],
            ] as Array<[DocumentsView, string]>
          ).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={view === value ? 'default' : 'ghost'}
              onClick={() => setView(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <Input
          placeholder={
            view === 'todos'
              ? 'Buscar documento...'
              : 'Buscar en los grupos...'
          }
          value={view === 'todos' ? search : groupSearch}
          onChange={(event) =>
            view === 'todos'
              ? handleSearch(event.target.value)
              : handleGroupSearch(event.target.value)
          }
          className="max-w-sm"
        />
      </div>

      {view === 'todos' ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <DataTable
            columns={visibleColumns}
            data={documents}
            emptyMessage={
              documentsQuery.isLoading ? 'Cargando documentos...' : 'No hay documentos'
            }
            initialSorting={showTitle ? [{ id: 'title', desc: false }] : []}
            fillHeight
          />
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span>
              {totalDocuments === 0
                ? 'Sin resultados'
                : `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, totalDocuments)} de ${totalDocuments}`}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page <= 1 || documentsQuery.isFetching}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                Anterior
              </Button>
              <span>
                Página {page} de {totalPages}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page >= totalPages || documentsQuery.isFetching}
                onClick={() =>
                  setPage((current) => Math.min(totalPages, current + 1))
                }
              >
                Siguiente
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {statsQuery.isLoading ? (
            <div className="rounded-md border border-dashed py-12 text-center text-sm text-muted-foreground">
              Cargando grupos...
            </div>
          ) : groups.length === 0 ? (
            <div className="rounded-md border border-dashed py-12 text-center text-sm text-muted-foreground">
              No hay documentos para mostrar.
            </div>
          ) : (
            groups.map((group) => {
              const key = `${view}:${group.id ?? 'none'}`
              const expanded = expandedGroups.includes(key)
              return (
                <section
                  key={key}
                  className="rounded-lg border bg-card p-3"
                >
                  <button
                    type="button"
                    onClick={() => toggleGroup(key)}
                    className="flex w-full items-center gap-2 text-left"
                  >
                    <ChevronRight
                      className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
                    />
                    <span className="text-sm font-semibold">
                      {group.name ??
                        (view === 'area' ? 'Sin área' : 'Sin categoría')}
                    </span>
                    <Badge variant="secondary">{group.total}</Badge>
                  </button>
                  {expanded && (
                    <div className="mt-3">
                      <DocumentGroup
                        groupBy={view}
                        groupId={group.id}
                        search={groupsQuerySearch}
                        columns={visibleColumns}
                        showTitle={showTitle}
                      />
                    </div>
                  )}
                </section>
              )
            })
          )}
        </div>
      )}

      {canPublish && (
        <BulkUploadDialog
          open={bulkOpen}
          onOpenChange={setBulkOpen}
          onUploaded={() =>
            queryClient.invalidateQueries({ queryKey: ['contents'] })
          }
        />
      )}

      {canPublish && (
        <DocumentUploadDialog
          open={open}
          onOpenChange={setOpen}
          onUploaded={() => {
            queryClient.invalidateQueries({ queryKey: ['contents'] })
          }}
        />
      )}

      <EditDocumentDialog
        content={editing}
        onClose={() => setEditing(null)}
        onSaved={() =>
          queryClient.invalidateQueries({ queryKey: ['contents'] })
        }
      />

      <PreviewDocumentDialog
        content={previewing}
        onClose={() => setPreviewing(null)}
        onDownload={download}
      />
    </div>
  )
}

function DocumentGroup({
  groupBy,
  groupId,
  search,
  columns,
  showTitle,
}: DocumentGroupPage) {
  const query = useInfiniteQuery({
    queryKey: ['contents', 'group-docs', groupBy, groupId, search],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const res = await api.get<ListResponse<ContentDto>>('/contents', {
        params: {
          type: 'document',
          limit: PAGE_SIZE,
          page: pageParam,
          q: search || undefined,
          ...(groupBy === 'area'
            ? { area: groupId ?? 'none' }
            : { category: groupId ?? 'none' }),
        },
      })
      return res.data
    },
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.limit < lastPage.total
        ? lastPage.page + 1
        : undefined,
  })

  const items = query.data?.pages.flatMap((group) => group.items) ?? []
  const total = query.data?.pages[0]?.total ?? 0

  if (query.isLoading) {
    return (
      <p className="text-sm text-muted-foreground">Cargando documentos...</p>
    )
  }

  return (
    <div className="space-y-2">
      <DataTable
        columns={columns}
        data={items}
        emptyMessage="Sin documentos"
        initialSorting={showTitle ? [{ id: 'title', desc: false }] : []}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {items.length} de {total}
        </span>
        {query.hasNextPage && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          >
            {query.isFetchingNextPage ? 'Cargando...' : 'Cargar más'}
          </Button>
        )}
      </div>
    </div>
  )
}

function EditDocumentDialog({
  content,
  onClose,
  onSaved,
}: {
  content: ContentDto | null
  onClose: () => void
  onSaved: () => void
}) {
  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<DocumentValues>({
    resolver: zodResolver(documentSchema),
  })
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const res = await api.get<CategoryDto[]>('/categories')
      return res.data
    },
  })

  const areasQuery = useQuery({
    queryKey: ['areas'],
    queryFn: async () => {
      const res = await api.get<AreaDto[]>('/areas')
      return res.data
    },
  })

  const editMutation = useMutation({
    mutationFn: async (data: DocumentValues) => {
      const file = fileRef.current?.files?.[0]
      if (!file) {
        await api.patch(`/contents/${content!.id}`, data)
        return
      }
      const form = new FormData()
      form.append('file', file)
      form.append('title', data.title)
      form.append('description', data.description ?? '')
      form.append('code', data.code ?? '')
      form.append('version', data.version ?? '')
      form.append('elaborationDate', data.elaborationDate ?? '')
      form.append('updateDate', data.updateDate ?? '')
      form.append('categoryId', data.categoryId ?? '')
      form.append('areaId', data.areaId ?? '')
      await api.patch(`/contents/${content!.id}`, form)
    },
    onSuccess: () => {
      onClose()
      onSaved()
    },
    onError: (err) => setError(getErrorMessage(err)),
  })

  // Prefill when content changes
  useEffect(() => {
    if (content) {
      if (fileRef.current) fileRef.current.value = ''
      reset({
        title: content.title,
        description: content.description ?? '',
        code: content.code ?? '',
        version: content.version ?? '',
        elaborationDate: content.elaborationDate ?? '',
        updateDate: content.updateDate ?? '',
        categoryId: content.category?.id ?? '',
        areaId: content.area?.id ?? '',
      })
    }
  }, [content, reset])

  function onSubmit(values: DocumentValues) {
    editMutation.mutate(values)
  }

  return (
    <Dialog
      open={!!content}
      onOpenChange={(open) => {
        if (!open) {
          setError(null)
          onClose()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Editar documento</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="edit-title">Nombre</Label>
            <Input id="edit-title" {...register('title')} />
            {errors.title && (
              <p className="text-xs text-destructive">{errors.title.message}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-desc">Descripción (opcional)</Label>
            <Textarea id="edit-desc" rows={2} {...register('description')} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="edit-code">Código</Label>
              <Input id="edit-code" {...register('code')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-version">Versión</Label>
              <Input id="edit-version" {...register('version')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-elab">Fecha de elaboración</Label>
              <Input id="edit-elab" type="date" {...register('elaborationDate')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-upd">Fecha de actualización</Label>
              <Input id="edit-upd" type="date" {...register('updateDate')} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Categoría</Label>
            <Controller
              control={control}
              name="categoryId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Sin categoría" />
                  </SelectTrigger>
                  <SelectContent>
                    {categoriesQuery.data?.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Área</Label>
            <Controller
              control={control}
              name="areaId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Sin área" />
                  </SelectTrigger>
                  <SelectContent>
                    {areasQuery.data?.map((area) => (
                      <SelectItem key={area.id} value={area.id}>
                        {area.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-file">Archivo</Label>
            <p className="text-xs text-muted-foreground">
              Actual: {content?.originalName ?? 'sin archivo adjunto'}
            </p>
            <Input
              id="edit-file"
              ref={fileRef}
              type="file"
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,application/pdf"
            />
            <p className="text-xs text-muted-foreground">
              Seleccione un archivo solo si desea reemplazar el actual.
            </p>
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={editMutation.isPending}>
              Guardar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PreviewDocumentDialog({
  content,
  onClose,
  onDownload,
}: {
  content: ContentDto | null
  onClose: () => void
  onDownload: (content: ContentDto) => void
}) {
  const pdf = content && isPdf(content.mimeType)

  return (
    <Dialog open={!!content} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[96vw]">
        <DialogHeader>
          <DialogTitle>{content?.title}</DialogTitle>
        </DialogHeader>
        {content && (
          <div className="space-y-3">
            {pdf ? (
              <iframe
                src={authedUrl(`/api/contents/${content.id}/file?preview=1`)}
                title={content.title}
                className="h-[85vh] w-full rounded-md border"
              />
            ) : (
              <div className="py-12 text-center text-muted-foreground">
                <FileText className="mx-auto size-10 opacity-40" />
                <p className="mt-2">
                  No hay vista previa para este tipo de archivo.
                </p>
                <Button
                  variant="outline"
                  className="mt-3"
                  onClick={() => onDownload(content)}
                >
                  <Download className="size-4" />
                  Descargar
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function DocumentUploadDialog({
  open,
  onOpenChange,
  onUploaded,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onUploaded: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [headerMessage, setHeaderMessage] = useState<string | null>(null)
  const [readingHeader, setReadingHeader] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<{
    name: string
    isPdf: boolean
  } | null>(null)
  const extractionId = useRef(0)
  const previewUrlRef = useRef<string | null>(null)
  const autoFilled = useRef<
    Partial<Record<'title' | 'code' | 'version' | 'elaborationDate' | 'updateDate', string>>
  >({})

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
      }
    }
  }, [])

  function updatePreview(file: File | null) {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = null
    }
    if (file && isPdfFile(file)) {
      previewUrlRef.current = URL.createObjectURL(file)
      setPreviewUrl(previewUrlRef.current)
    } else {
      setPreviewUrl(null)
    }
    setSelectedFile(
      file ? { name: file.name, isPdf: isPdfFile(file) } : null,
    )
  }

  const {
    register,
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<DocumentValues>({
    resolver: zodResolver(documentSchema),
    defaultValues: { title: '', description: '', categoryId: '', areaId: '' },
  })

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const res = await api.get<CategoryDto[]>('/categories')
      return res.data
    },
  })

  const areasQuery = useQuery({
    queryKey: ['areas'],
    queryFn: async () => {
      const res = await api.get<AreaDto[]>('/areas')
      return res.data
    },
  })

  const uploadMutation = useMutation({
    mutationFn: async (form: FormData) => {
      await api.post('/contents', form)
    },
    onSuccess: () => {
      setError(null)
      setHeaderMessage(null)
      autoFilled.current = {}
      updatePreview(null)
      reset()
      if (fileRef.current) fileRef.current.value = ''
      onOpenChange(false)
      onUploaded()
    },
    onError: (err) => setError(getErrorMessage(err)),
  })

  async function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    setHeaderMessage(null)
    const file = event.target.files?.[0]
    updatePreview(file ?? null)
    if (!file) return

    const requestId = ++extractionId.current
    setReadingHeader(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await api.post<ContentHeaderExtraction>(
        '/contents/extract-metadata',
        form,
      )
      // Una respuesta vieja no debe pisar la selección más reciente.
      if (requestId !== extractionId.current) return

      const data = res.data

      if (!data.supported) {
        setHeaderMessage(data.message)
        return
      }

      const fields: Array<
        [
          'title' | 'code' | 'version' | 'elaborationDate' | 'updateDate',
          string | null,
        ]
      > = [
        ['title', data.title],
        ['code', data.code],
        ['version', data.version],
        ['elaborationDate', data.elaborationDate],
        ['updateDate', data.updateDate],
      ]

      for (const [field, value] of fields) {
        const current = getValues(field) ?? ''
        const previousAuto = autoFilled.current[field] ?? ''
        const userEdited = current !== '' && current !== previousAuto
        if (userEdited) continue
        setValue(field, value ?? '')
        autoFilled.current[field] = value ?? ''
      }

      const found = [
        data.code ? `código ${data.code}` : null,
        data.version ? `versión ${data.version}` : null,
      ].filter(Boolean)

      setHeaderMessage(
        data.message ??
          (found.length > 0
            ? `Encabezado leído: ${found.join(', ')}`
            : 'Encabezado leído'),
      )
    } catch (err) {
      if (requestId === extractionId.current) {
        setHeaderMessage(getErrorMessage(err))
      }
    } finally {
      if (requestId === extractionId.current) {
        setReadingHeader(false)
      }
    }
  }

  function onSubmit(values: DocumentValues) {
    const file = fileRef.current?.files?.[0]
    if (!file) {
      setError('Debe seleccionar un archivo')
      return
    }
    const form = new FormData()
    form.append('file', file)
    form.append('title', values.title)
    form.append('description', values.description ?? '')
    form.append('code', values.code ?? '')
    form.append('version', values.version ?? '')
    form.append('elaborationDate', values.elaborationDate ?? '')
    form.append('updateDate', values.updateDate ?? '')
    form.append('type', 'document')
    if (values.categoryId) form.append('categoryId', values.categoryId)
    if (values.areaId) form.append('areaId', values.areaId)
    form.append('isPublished', 'true')
    uploadMutation.mutate(form)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          updatePreview(null)
          if (fileRef.current) fileRef.current.value = ''
        }
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[1100px]">
        <DialogHeader>
          <DialogTitle>Subir documento</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,480px)]">
            <div className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doc-title">Título</Label>
            <Input id="doc-title" {...register('title')} />
            {errors.title && (
              <p className="text-xs text-destructive">{errors.title.message}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="doc-desc">Descripción (opcional)</Label>
            <Textarea id="doc-desc" rows={2} {...register('description')} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="doc-code">Código</Label>
              <Input id="doc-code" {...register('code')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-version">Versión</Label>
              <Input id="doc-version" {...register('version')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-elab">Fecha de elaboración</Label>
              <Input id="doc-elab" type="date" {...register('elaborationDate')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="doc-upd">Fecha de actualización</Label>
              <Input id="doc-upd" type="date" {...register('updateDate')} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Categoría (opcional)</Label>
            <Controller
              control={control}
              name="categoryId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Sin categoría" />
                  </SelectTrigger>
                  <SelectContent>
                    {categoriesQuery.data?.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Área (opcional)</Label>
            <Controller
              control={control}
              name="areaId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Sin área" />
                  </SelectTrigger>
                  <SelectContent>
                    {areasQuery.data?.map((area) => (
                      <SelectItem key={area.id} value={area.id}>
                        {area.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Archivo</Label>
            <Input
              ref={fileRef}
              type="file"
              onChange={onFileSelected}
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,application/pdf"
            />
            {readingHeader && (
              <p className="text-xs text-muted-foreground">
                Leyendo encabezado del documento...
              </p>
            )}
            {!readingHeader && headerMessage && (
              <p className="text-xs text-muted-foreground">{headerMessage}</p>
            )}
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

            </div>

            <div className="min-w-0 space-y-1.5">
              <Label>Vista previa</Label>
              {selectedFile && previewUrl ? (
                <>
                  <iframe
                    src={previewUrl}
                    title={`Vista previa de ${selectedFile.name}`}
                    className="h-[65vh] w-full rounded-md border"
                  />
                  <p className="truncate text-xs text-muted-foreground">
                    {selectedFile.name}
                  </p>
                </>
              ) : (
                <div className="flex h-[65vh] flex-col items-center justify-center rounded-md border border-dashed px-4 text-center text-sm text-muted-foreground">
                  <FileText className="mb-2 size-8 opacity-40" />
                  {selectedFile
                    ? 'La vista previa solo está disponible para PDF.'
                    : 'Seleccioná un PDF para ver la vista previa.'}
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={uploadMutation.isPending}>
              <Upload className="size-4" />
              Subir
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

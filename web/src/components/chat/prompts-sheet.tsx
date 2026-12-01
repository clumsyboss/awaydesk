import * as React from "react"
import { BookmarkIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { useConfirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import { InputGroupButton } from "@/components/ui/input-group"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { confirmations } from "@/core/confirmations"
import { hub } from "@/core/hub"
import { checkPrompt } from "@/core/prompts"
import type { SavedPrompt } from "@/core/types"
import { useHub } from "@/core/use-hub"

type Form = { id?: string; title: string; text: string }

export function PromptsButton({
  text,
  onInsert,
}: {
  text: string
  onInsert: (prompt: string) => void
}) {
  const confirm = useConfirm()
  const prompts = useHub((s) => s.prompts)
  const connected = useHub((s) => s.connected)
  const [open, setOpen] = React.useState(false)
  const [form, setForm] = React.useState<Form | null>(null)
  const [error, setError] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const sorted = React.useMemo(
    () => [...prompts].sort((a, b) => b.updatedAt - a.updatedAt),
    [prompts]
  )

  const close = () => {
    setOpen(false)
    setForm(null)
    setError("")
  }
  const save = async () => {
    if (!form) return
    const ok = checkPrompt(form.title, form.text, prompts.length, !!form.id)
    if (!ok.ok) return setError(ok.why)
    setSaving(true)
    try {
      await hub.savePrompt({ id: form.id, title: ok.title, text: ok.text })
      setForm(null)
      setError("")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }
  const remove = async (p: SavedPrompt) => {
    if (!(await confirm(confirmations.deletePrompt(p.title)))) return
    try {
      await hub.deletePrompt(p.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <>
      <InputGroupButton
        size="icon-sm"
        aria-label="Saved prompts"
        onClick={() => setOpen(true)}
      >
        <BookmarkIcon />
      </InputGroupButton>
      <Sheet open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] overflow-y-auto rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader>
            <SheetTitle>
              {form ? (form.id ? "Edit saved prompt" : "Save a prompt") : "Saved prompts"}
            </SheetTitle>
            <SheetDescription>
              {form
                ? "Saved on the PC, so every device has it."
                : "Tap one to add it to your message."}
            </SheetDescription>
          </SheetHeader>
          {form ? (
            <form
              className="flex flex-col gap-3 px-4"
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              <Input
                value={form.title}
                maxLength={100}
                placeholder="Title (optional)"
                aria-label="Title"
                className="h-11 text-base"
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
              <Textarea
                value={form.text}
                rows={6}
                placeholder="The prompt"
                aria-label="Prompt text"
                className="max-h-64 min-h-32 text-base"
                onChange={(e) => setForm({ ...form, text: e.target.value })}
              />
              {error && <p className="text-sm text-destructive">{error}</p>}
              <div className="flex gap-2">
                <Button type="submit" className="h-11 flex-1" disabled={saving || !connected}>
                  Save
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  onClick={() => {
                    setForm(null)
                    setError("")
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-2 px-4">
              <Button
                variant="outline"
                className="h-11 justify-start"
                onClick={() => setForm({ title: "", text: text.trim() })}
              >
                <PlusIcon data-icon="inline-start" />
                {text.trim() ? "Save what I've typed" : "Add a prompt"}
              </Button>
              {error && <p className="text-sm text-destructive">{error}</p>}
              {sorted.length === 0 && (
                <p className="px-1 py-3 text-sm text-muted-foreground">
                  Nothing saved yet. Type something you ask often, then save it
                  here to reuse it in any chat.
                </p>
              )}
              {sorted.map((p) => (
                <div
                  key={p.id}
                  className="flex items-stretch gap-1 rounded-xl border bg-card"
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-l-xl px-3 py-2.5 text-left active:bg-muted"
                    onClick={() => {
                      onInsert(p.text)
                      close()
                    }}
                  >
                    <span className="truncate text-sm font-medium">{p.title}</span>
                    <span className="line-clamp-2 text-xs break-words text-muted-foreground">
                      {p.text}
                    </span>
                  </button>
                  <div className="flex items-center pr-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit ${p.title}`}
                      onClick={() => setForm({ id: p.id, title: p.title, text: p.text })}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${p.title}`}
                      onClick={() => remove(p)}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}

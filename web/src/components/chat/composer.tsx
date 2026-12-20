import * as React from "react"
import {
  ArrowUpIcon,
  CircleStopIcon,
  ClockIcon,
  CopyPlusIcon,
  MicIcon,
  PaperclipIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react"

import { useFilePicker } from "@/components/attachments/file-picker"
import { PickedAttachments } from "@/components/attachments/picked-attachments"
import { useDraft } from "@/components/attachments/use-draft"
import { PromptsButton } from "@/components/chat/prompts-sheet"
import { useDictation } from "@/components/chat/use-dictation"
import { useConfirm } from "@/components/confirm"
import { PasteMenu } from "@/components/pc/paste-menu"
import { SendLaterSheet } from "@/components/schedule/send-later-sheet"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { useMessageScroller } from "@/components/ui/message-scroller"
import { composerModeOf } from "@/core/chats"
import { confirmations } from "@/core/confirmations"
import { draftKey } from "@/core/drafts"
import { canSchedule, pendingCount } from "@/core/schedules"
import { sendLater } from "@/core/send-later"
import { DRAFT_KEPT, hub } from "@/core/hub"
import { clipboardUsable, insertAt } from "@/core/pc"
import { useHub } from "@/core/use-hub"
import { addPrompt } from "@/core/voice"
import type { Session } from "@/core/types"
import { attachmentsLabel } from "@/core/uploads"

export function Composer({ session }: { session: Session }) {
  const confirm = useConfirm()
  const draft = useDraft(draftKey(session.id))
  const scroller = useMessageScroller()
  const [later, setLater] = React.useState(false)
  React.useEffect(
    () => sendLater.listen((id) => id === session.id && setLater(true)),
    [session.id]
  )
  const picker = useFilePicker(draft.addFiles)
  const pcClipboard = useHub((s) => clipboardUsable(s.pc, s.via))
  const box = React.useRef<HTMLTextAreaElement>(null)
  const touched = React.useRef(false)
  const pasteText = (text: string) => {
    const el = box.current
    const at = touched.current && el ? el : null
    const r = insertAt(
      draft.text,
      text,
      at ? at.selectionStart : draft.text.length,
      at ? at.selectionEnd : draft.text.length
    )
    draft.setText(r.text)
    requestAnimationFrame(() => el?.setSelectionRange(r.caret, r.caret))
  }
  const voice = useDictation(draft.text, draft.setText)
  const mode = composerModeOf(session)
  const stoppable =
    mode === "chat" &&
    (session.status === "working" || session.status === "waiting")
  const attached = attachmentsLabel(draft.sent)
  const hasContent = !!draft.text.trim() || draft.ids.length > 0
  const connected = useHub((s) => s.connected)

  const send = async () => {
    if (mode === "resume") return resume()
    if (!hasContent || draft.uploading) return
    const message = draft.text.trim()
    if (
      mode === "inbox" &&
      !(await confirm(confirmations.sendToInbox(session, message, attached)))
    )
      return
    if (!hub.message(session, message, draft.ids, draft.snapshot())) return
    draft.clear()
    scroller.scrollToEnd()
  }

  const resume = async () => {
    if (!(await confirm(confirmations.resume(session, draft.text, attached))))
      return
    if (!hub.resume(session.id, draft.text.trim(), draft.ids, draft.snapshot()))
      return
    draft.clear()
  }

  const continueHere = async () => {
    if (
      !(await confirm(
        confirmations.continueHere(
          session,
          draft.text,
          attached,
          pendingCount(hub.getState().schedules, session.id)
        )
      ))
    )
      return
    if (
      !hub.continueHere(
        session.id,
        draft.text.trim(),
        draft.ids,
        draft.snapshot()
      )
    )
      return
    draft.clear()
  }

  const stop = async () => {
    if (await confirm(confirmations.stop(session))) hub.stop(session.id)
  }

  const placeholder =
    mode === "resume"
      ? "First message (optional)"
      : mode === "inbox"
        ? `Message the chat in ${session.source ?? "VS Code"}`
        : "Message Claude"

  return (
    <>
      <form
        className="shrink-0 border-t bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {!connected && hasContent && (
          <p
            role="status"
            data-testid="draft-kept"
            className="mx-auto mb-1.5 max-w-2xl px-1 text-xs text-amber-700 dark:text-amber-400"
          >
            {DRAFT_KEPT}
          </p>
        )}
        <InputGroup className="mx-auto max-w-2xl">
          {draft.files.length > 0 && (
            <InputGroupAddon align="block-start" className="px-1.5">
              <PickedAttachments
                items={draft.files}
                onRemove={draft.removeFile}
              />
            </InputGroupAddon>
          )}
          {(voice.listening || voice.note) && (
            <InputGroupAddon align="block-start" className="px-3">
              <p
                role="status"
                className={
                  voice.note
                    ? "text-xs font-normal text-destructive"
                    : "text-xs font-normal text-muted-foreground"
                }
              >
                {voice.note ||
                  (voice.interim
                    ? "Listening: " + voice.interim
                    : "Listening… tap the microphone to stop")}
              </p>
            </InputGroupAddon>
          )}
          <InputGroupTextarea
            ref={box}
            value={draft.text}
            onFocus={() => (touched.current = true)}
            rows={1}
            className="max-h-48 min-h-11"
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(e) => draft.setText(e.target.value)}
            onPaste={(e) => {
              const pasted = [...e.clipboardData.files]
              if (pasted.length) {
                e.preventDefault()
                draft.addFiles(pasted)
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <InputGroupAddon align="block-end" className="flex-wrap gap-1">
            {picker.input}
            <InputGroupButton
              size="icon-sm"
              aria-label="Attach photos or files"
              onClick={picker.open}
            >
              <PaperclipIcon />
            </InputGroupButton>
            {pcClipboard && (
              <PasteMenu
                onText={pasteText}
                onImage={(file) => draft.addFiles([file])}
              />
            )}
            <InputGroupButton
              size="icon-sm"
              aria-label={
                voice.listening
                  ? "Stop dictating"
                  : "Dictate a message in " + voice.language
              }
              title={
                voice.listening
                  ? "Stop dictating"
                  : "Dictate in " + voice.language
              }
              aria-pressed={voice.listening}
              className={
                voice.listening
                  ? "bg-destructive/15 text-destructive"
                  : undefined
              }
              onClick={voice.toggle}
            >
              {voice.listening ? <SquareIcon /> : <MicIcon />}
            </InputGroupButton>
            <PromptsButton
              text={draft.text}
              onInsert={(p) => draft.setText(addPrompt(draft.text, p))}
            />
            {mode !== "resume" && canSchedule(session) && (
              <InputGroupButton
                size="icon-sm"
                aria-label="Send later"
                onClick={() => setLater(true)}
              >
                <ClockIcon />
              </InputGroupButton>
            )}
            {mode === "inbox" && (
              <InputGroupButton
                size="sm"
                disabled={draft.uploading}
                onClick={continueHere}
              >
                <CopyPlusIcon />
                Continue here
              </InputGroupButton>
            )}
            {stoppable && (
              <InputGroupButton size="sm" onClick={stop}>
                <CircleStopIcon />
                Stop
              </InputGroupButton>
            )}
            <InputGroupButton
              type="submit"
              variant="default"
              size="sm"
              className="ml-auto"
              disabled={
                !connected ||
                draft.uploading ||
                (mode !== "resume" && !hasContent)
              }
            >
              {mode === "resume" ? (
                <>
                  <PlayIcon />
                  Resume here
                </>
              ) : (
                <>
                  {mode === "inbox"
                    ? `Send to ${session.source ?? "VS Code"}`
                    : "Send"}
                  <ArrowUpIcon />
                </>
              )}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {later && (
        <SendLaterSheet
          session={session}
          open
          onOpenChange={(open) => !open && setLater(false)}
        />
      )}
    </>
  )
}

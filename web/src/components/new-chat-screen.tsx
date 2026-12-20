import * as React from "react"
import { PaperclipIcon } from "lucide-react"

import { useFilePicker } from "@/components/attachments/file-picker"
import { PickedAttachments } from "@/components/attachments/picked-attachments"
import { useDraft } from "@/components/attachments/use-draft"
import { useConfirm } from "@/components/confirm"
import { Screen, ScreenBody, ScreenHeader } from "@/components/screen"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import {
  liveAccountLabel,
  newChatAccount,
  PIN_WHY_TEXT,
  pinFixText,
  startAccountLabel,
} from "@/core/accounts"
import { confirmations } from "@/core/confirmations"
import { folderName, labelOf, MODELS, PERMISSION_MODES } from "@/core/format"
import { draftKey } from "@/core/drafts"
import { DRAFT_KEPT, hub } from "@/core/hub"
import { navigation } from "@/core/navigation"
import { lastChoices, recentFolders, rememberChoices } from "@/core/preferences"
import { attachmentsLabel } from "@/core/uploads"
import { useHub } from "@/core/use-hub"

export function NewChatScreen() {
  const confirm = useConfirm()
  const accounts = useHub((s) => s.accounts)
  const views = useHub((s) => s.overview?.accounts)
  const defaultCwd = useHub((s) => s.defaultCwd)
  const sessions = useHub((s) => s.sessions)
  const [last] = React.useState(lastChoices)

  const [cwd, setCwd] = React.useState(last.cwd ?? "")
  const [picked, setPicked] = React.useState<string | null>(null)
  const [model, setModel] = React.useState(last.model ?? "")
  const [mode, setMode] = React.useState(last.mode ?? "")
  const draft = useDraft(draftKey())
  const picker = useFilePicker(draft.addFiles)
  const ready =
    (!!draft.text.trim() || draft.ids.length > 0) && !draft.uploading
  const connected = useHub((s) => s.connected)

  const folder = cwd.trim() || defaultCwd
  const others = accounts.others.filter((a) => a.name !== accounts.live?.name)
  const needPinning = (accounts.needPinning ?? []).filter(
    (a) => a.name !== accounts.live?.name
  )
  const liveLabel = liveAccountLabel(accounts)
  const account = newChatAccount({
    picked,
    remembered: last.account ?? "",
    folder,
    accounts,
    views: views ?? [],
  })
  const accountLabel = startAccountLabel(accounts, account)
  const folders = [
    ...new Set([...recentFolders(), ...sessions.map((s) => s.cwd)]),
  ]
    .filter(Boolean)
    .slice(0, 6)

  const start = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ready) return
    const ok = await confirm(
      confirmations.start({
        text: draft.text,
        cwd: folder,
        account: accountLabel,
        model: labelOf(MODELS, model),
        mode: labelOf(PERMISSION_MODES, mode),
        files: attachmentsLabel(draft.sent),
      })
    )
    if (!ok) return
    rememberChoices({ cwd: cwd.trim(), account, model, mode })
    if (
      !hub.start(
        {
          text: draft.text.trim(),
          attachments: draft.ids,
          cwd: cwd.trim(),
          model,
          mode,
          account,
        },
        draft.snapshot()
      )
    )
      return
    draft.clear()
  }

  return (
    <Screen>
      <ScreenHeader title="New chat" back />
      <ScreenBody>
        <form onSubmit={start}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-text">What should Claude do?</FieldLabel>
              <Textarea
                id="new-text"
                value={draft.text}
                autoFocus
                className="min-h-28"
                onChange={(e) => draft.setText(e.target.value)}
                onPaste={(e) => {
                  const pasted = [...e.clipboardData.files]
                  if (pasted.length) {
                    e.preventDefault()
                    draft.addFiles(pasted)
                  }
                }}
              />
              <PickedAttachments
                items={draft.files}
                onRemove={draft.removeFile}
              />
              {picker.input}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={picker.open}
              >
                <PaperclipIcon data-icon="inline-start" />
                Add photos or files
              </Button>
            </Field>
            <Field>
              <FieldLabel htmlFor="new-cwd">Folder on the PC</FieldLabel>
              <Input
                id="new-cwd"
                value={cwd}
                placeholder={defaultCwd}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setCwd(e.target.value)
                  setPicked(null)
                }}
              />
              {folders.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {folders.map((f) => (
                    <Badge
                      key={f}
                      variant={f === cwd ? "default" : "outline"}
                      render={
                        <button
                          type="button"
                          title={f}
                          onClick={() => {
                            setCwd(f)
                            setPicked(null)
                          }}
                        />
                      }
                    >
                      {folderName(f)}
                    </Badge>
                  ))}
                </div>
              )}
            </Field>
            {(others.length > 0 || needPinning.length > 0) && (
              <Field>
                <FieldLabel htmlFor="new-account">Account</FieldLabel>
                <NativeSelect
                  id="new-account"
                  className="w-full"
                  value={account}
                  onChange={(e) => setPicked(e.target.value)}
                >
                  <NativeSelectOption value="">{liveLabel}</NativeSelectOption>
                  {others.map((a) => (
                    <NativeSelectOption key={a.name} value={a.name}>
                      {a.label}
                    </NativeSelectOption>
                  ))}
                  {needPinning.map((a) => (
                    <NativeSelectOption key={a.name} value={a.name} disabled>
                      {a.label} (not available)
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {needPinning.length > 0 && (
                  <ul className="flex flex-col gap-1.5 text-muted-foreground">
                    {needPinning.map((a) => (
                      <li
                        key={a.name}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="min-w-0">
                          {a.label}: {PIN_WHY_TEXT[a.why]}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            navigation.go({ name: "accounts", account: a.name })
                          }
                        >
                          {pinFixText(a.why)}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="new-model">Model</FieldLabel>
              <NativeSelect
                id="new-model"
                className="w-full"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                {MODELS.map((m) => (
                  <NativeSelectOption key={m.value} value={m.value}>
                    {m.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="new-mode">Permissions</FieldLabel>
              <NativeSelect
                id="new-mode"
                className="w-full"
                value={mode}
                onChange={(e) => setMode(e.target.value)}
              >
                {PERMISSION_MODES.map((m) => (
                  <NativeSelectOption key={m.value} value={m.value}>
                    {m.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>
                Skipping permission checks entirely can't be chosen from the
                phone.
              </FieldDescription>
            </Field>
            {!connected && ready && (
              <p
                role="status"
                data-testid="draft-kept"
                className="text-xs text-amber-700 dark:text-amber-400"
              >
                {DRAFT_KEPT}
              </p>
            )}
            <Button type="submit" size="lg" disabled={!ready || !connected}>
              Start
            </Button>
          </FieldGroup>
        </form>
      </ScreenBody>
    </Screen>
  )
}

import { useEffect, useRef, useState } from "react"
import { api } from "../api"
import { LoadingIcon, TrashIcon } from "../Icons"
import type { NativeSessionSurfaceTarget } from "../native-session-discovery"
import { useDialogDismiss } from "../useDialogDismiss"
import { useTranslator } from "../useTranslator"

/**
 * Delete belongs to the Session that is open, not to the navigation list.
 *
 * Keeping it in the sidebar heading meant the most consequential Session action was detached from
 * the Session it acts on: the button appeared next to New Session, changed meaning with every
 * selection, and was invisible while the phone showed only the chat. It now lives in the chat
 * header of the open Session. ACP hides it in Harness Remote; native HTTP deletes it in the harness.
 *
 * Rename is not here. It edits one string that the header already displays, so it is an inline edit
 * of that heading (`native-session-rename.tsx`) rather than a second panel that hides it.
 */
type Props = {
  target: NativeSessionSurfaceTarget
  onDeleteStarted?: (key: string) => void
  onDeleteFailed?: (key: string) => void
  onDeleted: (key: string) => void
  /** Supplied by a shell with its own action menu; otherwise use the existing icon trigger. */
  deleteOpen?: boolean
  onDismissDelete?: () => void
  archiveOtherAccounts?: () => Promise<void>
}

export function NativeSessionActions({ target, onDeleteStarted, onDeleteFailed, onDeleted, deleteOpen, onDismissDelete, archiveOtherAccounts }: Props) {
  const t = useTranslator()
  const [mode, setMode] = useState<"delete" | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const deleteRef = useRef<HTMLDivElement>(null)
  const showing = deleteOpen ?? mode === "delete"
  const archiving = deleteOpen !== undefined && target.transport === "acp"
  const action = archiving ? "Archive chat" : t("sf.deleteSession")

  // Switching Session must never leave a primed deletion pointing at the Session the user just
  // navigated to.
  useEffect(() => {
    setMode(null)
    setBusy(false)
    setError(null)
  }, [target.key])

  const close = () => {
    if (busy) return
    setMode(null)
    setError(null)
    onDismissDelete?.()
  }

  useDialogDismiss(deleteRef, close, { enabled: showing })

  if (!target.deleteSupported) return null

  function beginDelete() {
    if (busy) return
    setError(null)
    setMode("delete")
  }

  async function deleteSession() {
    if (busy) return
    setBusy(true)
    setError(null)
    onDeleteStarted?.(target.key)
    try {
      if (archiving) await archiveOtherAccounts?.()
      await api.deleteSession(target.config, target.sessionID, target.directory)
      setMode(null)
      onDismissDelete?.()
      onDeleted(target.key)
    } catch (reason) {
      onDeleteFailed?.(target.key)
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hr-session-actions">
      {deleteOpen === undefined ? (
        <button
          type="button"
          className="tdw-icon-button hr-session-action-danger"
          onClick={beginDelete}
          disabled={busy}
          aria-expanded={mode === "delete"}
          aria-label={t("sf.deleteSession")}
          title={t("sf.deleteSession")}
        >
          <TrashIcon size={15} />
        </button>
      ) : null}

      {showing ? <div className="hr-session-action-backdrop" role="presentation" onMouseDown={close} /> : null}

      {showing ? (
        <div className="hr-session-action-panel" role="dialog" aria-modal="true" aria-label={action} ref={deleteRef}>
          <div className="hr-session-action-heading">
            <div>
              <strong>{archiving ? `Archive “${target.title}”?` : t("sf.deleteSessionTitle", { title: target.title })}</strong>
              <small>{archiving
                ? `This hides the chat ${archiveOtherAccounts ? "on both accounts" : "on this machine"} and may stop an active turn. Native history is kept.`
                : t(target.transport === "acp" ? "sf.hideSessionSubtitle" : "sf.deleteSubtitle", { agent: target.agentLabel })}</small>
            </div>
            <button type="button" className="tdw-icon-button" data-dismiss="session-actions" onClick={close} disabled={busy} aria-label={t("sf.closeDelete")}>×</button>
          </div>
          {error ? <div className="hr-session-action-error" role="alert">{error}</div> : null}
          <div className="hr-session-action-buttons">
            <button type="button" className="tdw-button secondary" data-autofocus onClick={close} disabled={busy}>{t("sf.keepSession")}</button>
            <button type="button" className="tdw-button danger" onClick={() => void deleteSession()} disabled={busy}>
              {busy ? <LoadingIcon size={15} /> : null}
              {busy ? archiving ? "Archiving…" : t("sf.deleting") : action}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

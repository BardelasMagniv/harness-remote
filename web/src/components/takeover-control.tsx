type TakeoverControlProps = {
  reason: string
  takingBack: boolean
  onTakeBack: () => void
}

export function TakeoverControl({ reason, takingBack, onTakeBack }: TakeoverControlProps) {
  return (
    <div className="tdw-conversation-event tdw-takeover-control">
      <span role="status">CTO controlling · {reason}</span>
      <button type="button" disabled={takingBack} onClick={onTakeBack}>Take back</button>
    </div>
  )
}

// For screen readers only: what changed on its own, away from focus. Each line sits in a region that
// is always there, because one added together with its text often goes unread.
export function Announcements({ messages }: { messages: (string | null)[] }): React.JSX.Element {
  return (
    <div aria-live="polite" className="sr-only">
      {messages.map((message, index) => (
        <p key={index}>{message}</p>
      ))}
    </div>
  )
}

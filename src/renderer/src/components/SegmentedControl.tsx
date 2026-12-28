import { useRef } from 'react'
import { nextRadioIndex } from '@/lib/roving-index'
import { cn } from '@/lib/utils'

// One tab stop for the whole group; arrows move and select, as native radios do.
export function SegmentedControl<Value extends string>({
  label,
  value,
  options,
  onChange,
  className,
  optionClassName
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: React.ReactNode }[]
  onChange: (value: Value) => void
  className: string
  optionClassName: string
}): React.JSX.Element {
  const buttons = useRef<(HTMLButtonElement | null)[]>([])

  return (
    <div role="radiogroup" aria-label={label} className={className}>
      {options.map((option, index) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              const next = nextRadioIndex(event.key, index, options.length)
              if (next === null) return
              event.preventDefault()
              onChange(options[next].value)
              buttons.current[next]?.focus()
            }}
            className={cn(
              'rounded-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              optionClassName,
              active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

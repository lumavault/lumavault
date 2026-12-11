import { passwordSchema } from '#auth/schemas'
import { cn } from '#lib/utils'
import { CheckIcon, CircleIcon } from 'lucide-react'

// Read from the shared schema so the checklist cannot drift from what submit accepts.
const MIN_PASSWORD_LENGTH = passwordSchema.minLength ?? 0
// Passphrases at least this long earn a bonus point even without every character class.
const LONG_PASSWORD_LENGTH = 16
const MAX_SCORE = 4

const SCORE_LABELS = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'] as const
const SEGMENT_TONES = [
  'bg-destructive',
  'bg-destructive',
  'bg-amber-500',
  'bg-emerald-500',
  'bg-emerald-500',
] as const

type PasswordScore = 0 | 1 | 2 | 3 | 4

interface PasswordCheck {
  id: 'length' | 'case' | 'number' | 'symbol'
  label: string
  met: boolean
}

interface PasswordStrengthResult {
  score: PasswordScore
  label: (typeof SCORE_LABELS)[number]
  checks: PasswordCheck[]
}

/** Scores a password from 0 to 4 on length and character variety, locally. */
function scorePassword(value: string): PasswordStrengthResult {
  const longEnough = value.length >= MIN_PASSWORD_LENGTH
  const checks: PasswordCheck[] = [
    {
      id: 'length',
      label: `At least ${MIN_PASSWORD_LENGTH} characters`,
      met: longEnough,
    },
    {
      id: 'case',
      label: 'Upper and lower case',
      met: /\p{Ll}/u.test(value) && /\p{Lu}/u.test(value),
    },
    { id: 'number', label: 'A number', met: /\p{N}/u.test(value) },
    { id: 'symbol', label: 'A symbol', met: /[^\p{L}\p{N}]/u.test(value) },
  ]

  let score = checks.filter((check) => check.met).length
  if (value.length >= LONG_PASSWORD_LENGTH) score += 1
  // The sign-up rules reject short passwords, so they never rate above Weak.
  if (!longEnough) score = Math.min(score, 1)
  const clamped = Math.min(score, MAX_SCORE) as PasswordScore

  return { score: clamped, label: SCORE_LABELS[clamped], checks }
}

interface PasswordStrengthProps {
  value: string
  className?: string
}

/** A four-segment strength meter with a requirement checklist. Shows nothing for an empty value. */
function PasswordStrength({ value, className }: PasswordStrengthProps) {
  const { score, label, checks } = scorePassword(value)

  // The live region stays mounted while empty, since screen readers skip regions inserted with text.
  return (
    <div
      data-slot="password-strength"
      data-score={value ? score : undefined}
      className={cn(value ? 'flex flex-col gap-1.5' : 'sr-only', className)}
    >
      {value ? (
        <div aria-hidden="true" className="grid grid-cols-4 gap-1">
          {Array.from({ length: MAX_SCORE }, (_, index) => (
            <span
              key={index}
              data-slot="password-strength-segment"
              data-filled={index < score || undefined}
              className={cn(
                'h-1 rounded-full bg-muted transition-colors',
                index < score && SEGMENT_TONES[score],
              )}
            />
          ))}
        </div>
      ) : null}
      <p aria-live="polite" className="text-xs/relaxed text-muted-foreground">
        {value ? `Strength: ${label}` : null}
      </p>
      {value ? (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs/relaxed">
          {checks.map((check) => (
            <li
              key={check.id}
              data-met={check.met || undefined}
              className="flex items-center gap-1.5 text-muted-foreground data-met:text-foreground"
            >
              {check.met ? (
                <CheckIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
              ) : (
                <CircleIcon aria-hidden="true" className="size-3 shrink-0" />
              )}
              <span className="sr-only">
                {check.met ? 'Met: ' : 'Not met: '}
              </span>
              <span>{check.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export { PasswordStrength, scorePassword }
export type {
  PasswordCheck,
  PasswordScore,
  PasswordStrengthProps,
  PasswordStrengthResult,
}

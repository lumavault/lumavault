import type * as React from 'react'
import {
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from '@lumavault/ui/components/ui/field'

export interface SetupSectionProps {
  step: number
  title: string
  description?: string
  children: React.ReactNode
}

// Numbered sections keep the one-screen form scannable without turning it into a wizard.
export function SetupSection({
  step,
  title,
  description,
  children,
}: SetupSectionProps) {
  return (
    <FieldSet>
      <FieldLegend className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="lv-num flex size-5 items-center justify-center rounded-full bg-(--glow) text-[0.6875rem] font-semibold text-primary dark:text-(--ring)"
        >
          {step}
        </span>
        {title}
      </FieldLegend>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <FieldGroup>{children}</FieldGroup>
    </FieldSet>
  )
}

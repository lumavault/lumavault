import * as React from 'react'

export type CinemaLogoProps = Omit<React.SVGProps<SVGSVGElement>, 'viewBox'>

// Minimal horizontal Luma Pass ticket mark paired with the Cinema wordmark.
export function CinemaLogo(props: CinemaLogoProps) {
  const id = React.useId()
  const bodyGradId = `${id}-body`
  const stubGradId = `${id}-stub`
  const perfMaskId = `${id}-perfs`

  return (
    <svg viewBox="0 0 40 24" fill="none" aria-hidden="true" {...props}>
      <defs>
        <linearGradient
          id={bodyGradId}
          x1="14"
          y1="2"
          x2="14"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#32414f" />
          <stop offset="100%" stopColor="#161f28" />
        </linearGradient>
        <linearGradient
          id={stubGradId}
          x1="34"
          y1="2"
          x2="34"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2dd4bf" />
          <stop offset="100%" stopColor="#0f857d" />
        </linearGradient>
        <mask
          id={perfMaskId}
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          width="40"
          height="24"
        >
          <rect width="40" height="24" fill="white" />
          <circle cx="28.5" cy="7.2" r="1.25" fill="black" />
          <circle cx="28.5" cy="12" r="1.25" fill="black" />
          <circle cx="28.5" cy="16.8" r="1.25" fill="black" />
        </mask>
      </defs>
      <g mask={`url(#${perfMaskId})`}>
        <path
          d="M5 2H26.4L28 4.1V19.9L26.4 22H5A3 3 0 0 1 2 19V15.5A3.5 3.5 0 0 0 2 8.5V5A3 3 0 0 1 5 2Z"
          fill={`url(#${bodyGradId})`}
          stroke="currentColor"
          strokeOpacity="0.28"
          strokeWidth="1"
        />
        <path
          d="M30.6 2H35A3 3 0 0 1 38 5V8.5A3.5 3.5 0 0 0 38 15.5V19A3 3 0 0 1 35 22H30.6L29 19.9V4.1L30.6 2Z"
          fill={`url(#${stubGradId})`}
        />
      </g>
    </svg>
  )
}

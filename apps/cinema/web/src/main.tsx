import './styles.css'

import { StrictMode } from 'react'
import { CinemaApp } from '#/router'
import { createRoot } from 'react-dom/client'

const root = document.getElementById('root')
if (!root) {
  throw new Error('Cinema root element #root not found')
}

createRoot(root).render(
  <StrictMode>
    <CinemaApp />
  </StrictMode>,
)
